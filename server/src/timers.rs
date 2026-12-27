//! Starts and stops the music, or runs a script, at set times.

use crate::{
    App, api,
    api::{Outcome, Params, Problem, Reply},
    automatic,
    mpd::Command,
    scripts::{self, Run, Scripts},
    store::Kind,
};
use jiff::{Span, ToSpan, ZonedDateTime, civil::Weekday};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::time::sleep;

pub const LIST: &str = "timers";
/// Lower numbers belonged to myMPD itself.
const FIRST_ID: i64 = 101;
const DAY: i64 = 86_400;
/// 12 weeks.
const MAX_INTERVAL: i64 = 7_257_600;
/// Short enough to notice when the clock was changed.
const LONGEST_SLEEP: Duration = Duration::from_secs(20);
/// After a longer sleep of the computer, it is too late to wake anybody up.
const TOO_LATE: i64 = 300;
/// Days to look ahead for the next run. Every 12 weeks on another day than the first may never happen.
const HORIZON: i32 = 400;

fn number(timer: &Value, name: &str) -> i64 {
    timer[name].as_i64().unwrap_or(0)
}

fn is_allowed(timer: &Value, time: &ZonedDateTime) -> bool {
    let day = time.weekday().since(Weekday::Monday) as usize;
    timer["weekdays"][day] == true
}

/// The start time of a timer, some days after the day of the given time.
fn start_time(timer: &Value, day: &ZonedDateTime, days: i32) -> Option<ZonedDateTime> {
    let date = day.date().checked_add(days.days()).ok()?;
    let hour = i8::try_from(number(timer, "startHour")).ok()?;
    let minute = i8::try_from(number(timer, "startMinute")).ok()?;
    date.at(hour, minute, 0, 0)
        .to_zoned_datetime(day.time_zone().clone())
        .ok()
}

/// The first start time after the given time.
fn first(timer: &Value, after: &ZonedDateTime) -> Option<ZonedDateTime> {
    (0..=7)
        .filter_map(|days| start_time(timer, after, days))
        .find(|time| time > after && is_allowed(timer, time))
}

/// When a timer runs next. "since" is when it was saved.
fn next(timer: &Value, since: &ZonedDateTime, after: &ZonedDateTime) -> Option<ZonedDateTime> {
    let interval = number(timer, "interval");
    if interval <= 0 || interval == DAY {
        return first(timer, after);
    }
    if interval > DAY {
        // Counts from its first run, or every start of the server would begin anew.
        let mut time = first(timer, since)?;
        // Whole days, so it keeps its time of day when the clocks change.
        let step: Span = match interval % DAY {
            0 => (interval / DAY).days(),
            _ => interval.seconds(),
        };
        let end = after.checked_add(HORIZON.days()).ok()?;
        while time <= *after || !is_allowed(timer, &time) {
            time = time.checked_add(step).ok()?;
            if time > end {
                return None;
            }
        }
        return Some(time);
    }
    // Several times a day, counted from the start time of each day.
    let today = start_time(timer, after, 0)?;
    let mut start = match today > *after {
        true => start_time(timer, after, -1)?,
        false => today,
    };
    let steps = (after.timestamp().as_second() - start.timestamp().as_second()) / interval + 1;
    start = start.checked_add((steps * interval).seconds()).ok()?;
    if is_allowed(timer, &start) {
        return Some(start);
    }
    // Starts again at midnight of the next day that is ticked.
    let day = (1..=7)
        .filter_map(|days| {
            let date = after.date().checked_add(days.days()).ok()?;
            date.to_zoned_datetime(after.time_zone().clone()).ok()
        })
        .find(|day| is_allowed(timer, day))?;
    let before = day.checked_sub(1.second()).ok()?;
    let anchor = start_time(timer, &before, 0)?;
    let steps =
        (before.timestamp().as_second() - anchor.timestamp().as_second()).div_euclid(interval) + 1;
    anchor.checked_add((steps * interval).seconds()).ok()
}

fn next_run(timer: &Value, after: &ZonedDateTime) -> Option<ZonedDateTime> {
    if timer["enabled"] != true {
        return None;
    }
    let since = jiff::Timestamp::from_second(number(timer, "since")).ok()?;
    next(
        timer,
        &since.to_zoned_datetime(after.time_zone().clone()),
        after,
    )
}

fn read(params: &Params<'_>) -> Result<Value, Problem> {
    let weekdays = params.list("weekdays", Value::as_bool)?;
    if weekdays.len() != 7 {
        return Err(Problem::invalid("weekdays"));
    }
    Ok(json!({
        "timerid": params.id("timerid")?,
        "name": params.filled("name")?,
        "interval": params.number("interval", -1, MAX_INTERVAL)?,
        "enabled": params.flag("enabled")?,
        "startHour": params.number("startHour", 0, 23)?,
        "startMinute": params.number("startMinute", 0, 59)?,
        "action": params.filled("action")?,
        "subaction": params.filled("subaction")?,
        "volume": params.number("volume", 0, 100)?,
        "playlist": params.text("playlist")?,
        "preset": params.text("preset")?,
        "weekdays": weekdays,
        "arguments": scripts::arguments(params)?,
        "since": ZonedDateTime::now().timestamp().as_second(),
    }))
}

fn position(timers: &[Value], id: i64) -> Result<usize, Problem> {
    let mut timers = timers.iter();
    let position = timers.position(|timer| timer["timerid"] == id);
    position.ok_or_else(|| Problem::new("timer", "Timer with given id not found"))
}

/// TIMER_...
pub fn answer(app: &App, method: &str, params: &Params<'_>) -> Outcome {
    let Some(scripts) = &app.scripts else {
        return Ok(Reply::AskMympd);
    };
    let store = scripts.store();
    let hide = |mut timer: Value| {
        if let Some(timer) = timer.as_object_mut() {
            timer.shift_remove("since");
        }
        timer
    };
    let message = match method {
        "TIMER_LIST" => {
            return api::page(params, store.list(LIST)?.into_iter().map(hide).collect());
        }
        "TIMER_GET" => {
            let mut timers = store.list(LIST)?;
            let position = position(&timers, params.id("timerid")?)?;
            return Ok(Reply::Data(hide(timers.remove(position))));
        }
        "TIMER_SAVE" => {
            let mut timer = read(params)?;
            store.change_list(LIST, |timers| {
                if timer["timerid"] == 0 {
                    let used = timers.iter().map(|timer| number(timer, "timerid"));
                    timer["timerid"] = json!(used.max().unwrap_or(0).max(FIRST_ID - 1) + 1);
                }
                match position(timers, number(&timer, "timerid")) {
                    Ok(position) => timers[position] = timer,
                    Err(_) => timers.push(timer),
                }
                Ok(())
            })?;
            "Timer saved successfully"
        }
        "TIMER_RM" => {
            let id = params.id("timerid")?;
            store.change_list(LIST, |timers| {
                timers.remove(position(timers, id)?);
                Ok(())
            })?;
            "ok"
        }
        "TIMER_TOGGLE" => {
            let id = params.id("timerid")?;
            store.change_list(LIST, |timers| {
                let position = position(timers, id)?;
                timers[position]["enabled"] = json!(timers[position]["enabled"] != true);
                Ok(())
            })?;
            "ok"
        }
        _ => return Ok(Reply::AskMympd),
    };
    scripts.timers_changed.notify_one();
    Ok(Reply::Done("timer", message))
}

async fn start_music(app: &App, timer: &Value) -> Result<(), Problem> {
    let mpd = &app.player.mpd;
    let text = |name: &str| timer[name].as_str().unwrap_or_default();
    // Not every player can change its volume, and music matters more.
    let volume = Command::new("setvol").arg(number(timer, "volume"));
    if let Err(error) = mpd.one(volume).await {
        eprintln!("A timer could not set the volume: {error}");
    }
    if !text("playlist").is_empty() {
        let load = Command::new("load").arg(text("playlist"));
        mpd.run(&[Command::new("clear"), load]).await?;
    }
    if let (Some(automatic), false) = (&app.automatic, text("preset").is_empty()) {
        match automatic.store.get(Kind::Preset, text("preset"))? {
            Some(preset) => {
                automatic::set_options(app, automatic, &Params::new(&preset)).await?;
            }
            None => eprintln!("A timer could not find the preset {}", text("preset")),
        }
    }
    mpd.one(Command::new("play")).await?;
    Ok(())
}

async fn run(app: &App, scripts: &Arc<Scripts>, timer: &Value) {
    let subaction = timer["subaction"].as_str().unwrap_or_default();
    let result = match (timer["action"].as_str(), subaction) {
        (Some("script"), script) => {
            let run = Run::new("timer", timer["arguments"].clone());
            scripts::start(app, scripts, script, run);
            Ok(())
        }
        (_, "startplay") => start_music(app, timer).await,
        (_, "stopplay") => {
            let stop = app.player.mpd.one(Command::new("stop")).await;
            stop.map(|_| ()).map_err(Problem::from)
        }
        _ => Err(Problem::new("timer", "Unknown action")),
    };
    if let Err(problem) = result {
        eprintln!("The timer {} failed: {problem:?}", timer["name"]);
    }
    // One that runs only once.
    let interval = number(timer, "interval");
    if interval > 0 {
        return;
    }
    let changed = scripts.store().change_list(LIST, |timers| {
        // Unless somebody changed it at this very moment.
        if let Some(position) = timers.iter().position(|it| it == timer) {
            match interval {
                0 => timers[position]["enabled"] = json!(false),
                _ => drop(timers.remove(position)),
            }
        }
        Ok(())
    });
    if let Err(problem) = changed {
        eprintln!("{problem:?}");
    }
}

/// Runs the timers for as long as the server does.
pub async fn follow(app: App, scripts: Arc<Scripts>) {
    let mut checked = ZonedDateTime::now();
    loop {
        let timers = scripts.store().list(LIST).unwrap_or_default();
        let runs = || {
            let runs = timers.iter();
            runs.filter_map(|timer| Some((timer, next_run(timer, &checked)?)))
        };
        let soonest = runs().map(|(_, time)| time).min();
        let wait = soonest.map_or(LONGEST_SLEEP, |time| {
            let wait = time
                .timestamp()
                .duration_since(ZonedDateTime::now().timestamp());
            Duration::try_from(wait).unwrap_or_default()
        });
        let mut changed = false;
        tokio::select! {
            biased;
            () = sleep(wait.min(LONGEST_SLEEP)) => {}
            () = scripts.timers_changed.notified() => changed = true,
        }
        let now = ZonedDateTime::now();
        if !changed {
            for (timer, time) in runs().filter(|(_, time)| *time <= now) {
                let late = now.timestamp().as_second() - time.timestamp().as_second();
                if late <= TOO_LATE {
                    run(&app, &scripts, timer).await;
                }
            }
        }
        checked = now;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> ZonedDateTime {
        text.parse().unwrap()
    }

    fn timer(interval: i64, hour: i64, minute: i64, days: &[usize]) -> Value {
        let weekdays: Vec<_> = (0..7).map(|day| days.contains(&day)).collect();
        json!({
            "interval": interval, "startHour": hour, "startMinute": minute, "weekdays": weekdays,
        })
    }

    const ALL: [usize; 7] = [0, 1, 2, 3, 4, 5, 6];
    /// A Sunday.
    const NOON: &str = "2026-12-27T12:00:00+07:00[Asia/Ho_Chi_Minh]";

    fn after(timer: &Value, time: &str) -> String {
        let time = at(time);
        let next = next(timer, &time, &time).unwrap();
        next.strftime("%a %d %H:%M:%S").to_string()
    }

    #[test]
    fn runs_daily_on_the_ticked_days() {
        assert_eq!(after(&timer(DAY, 13, 0, &ALL), NOON), "Sun 27 13:00:00");
        assert_eq!(after(&timer(DAY, 12, 0, &ALL), NOON), "Mon 28 12:00:00");
        assert_eq!(after(&timer(DAY, 13, 0, &[0, 2]), NOON), "Mon 28 13:00:00");
        // The same day a week later.
        assert_eq!(after(&timer(0, 11, 0, &[6]), NOON), "Sun 03 11:00:00");
        assert!(next(&timer(DAY, 1, 0, &[]), &at(NOON), &at(NOON)).is_none());
    }

    #[test]
    fn repeats_within_a_day() {
        assert_eq!(after(&timer(5, 0, 0, &ALL), NOON), "Sun 27 12:00:05");
        assert_eq!(after(&timer(3600, 8, 30, &ALL), NOON), "Sun 27 12:30:00");
        // Before its start time, it goes on from the day before.
        assert_eq!(after(&timer(7200, 13, 30, &ALL), NOON), "Sun 27 13:30:00");
        // Not on Sundays.
        assert_eq!(after(&timer(3600, 8, 30, &[0]), NOON), "Mon 28 00:30:00");
    }

    #[test]
    fn counts_weeks_from_the_first_run() {
        let every_two_weeks = timer(14 * DAY, 7, 0, &[0]);
        let run = |after: &str| {
            let next = next(&every_two_weeks, &at(NOON), &at(after)).unwrap();
            next.strftime("%a %d %b %H:%M").to_string()
        };
        assert_eq!(run(NOON), "Mon 28 Dec 07:00");
        assert_eq!(
            run("2026-12-28T07:00:00+07:00[Asia/Ho_Chi_Minh]"),
            "Mon 11 Jan 07:00"
        );
        assert_eq!(
            run("2027-01-10T07:00:00+07:00[Asia/Ho_Chi_Minh]"),
            "Mon 11 Jan 07:00"
        );
    }

    #[test]
    fn keeps_its_time_when_the_clocks_change() {
        let daily = timer(DAY, 7, 0, &ALL);
        let before = "2026-03-28T12:00:00+01:00[Europe/Berlin]";
        assert_eq!(after(&daily, before), "Sun 29 07:00:00");
    }
}
