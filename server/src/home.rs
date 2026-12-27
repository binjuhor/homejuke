//! Shortcuts and widgets of the home page.

use crate::{
    App, api,
    api::{Outcome, Params, Problem, Reply},
    scripts,
};
use serde_json::{Value, json};

pub const LIST: &str = "home";

fn at(items: &[Value], position: i64, message: &str) -> Result<usize, Problem> {
    let position = position as usize;
    match position < items.len() {
        true => Ok(position),
        false => Err(Problem::new("home", message)),
    }
}

/// HOME_...
pub fn answer(app: &App, method: &str, params: &Params<'_>) -> Outcome {
    let Some(scripts) = &app.scripts else {
        return Ok(Reply::AskMympd);
    };
    let store = scripts.store();
    let refresh = || i64::from(u16::MAX);
    let (item, problem) = match method {
        "HOME_ICON_LIST" => return api::page(params, store.list(LIST)?),
        "HOME_ICON_GET" => {
            let items = store.list(LIST)?;
            let position = at(&items, params.id("pos")?, "Can not get home icon")?;
            let icon = &items[position];
            return Ok(Reply::Data(json!({ "data": icon, "returnedEntities": 1 })));
        }
        "HOME_ICON_MOVE" => {
            let (from, to) = (params.id("from")?, params.id("to")?);
            store.change_list(LIST, |items| {
                let from = at(items, from, "Can not move home icon")?;
                let item = items.remove(from);
                // "to" is the item to end up in front of.
                let to = to as usize;
                let to = if from < to { to - 1 } else { to };
                items.insert(to.min(items.len()), item);
                Ok(())
            })?;
            app.player.announce("update_home", json!({}));
            return Ok(Reply::Done("home", "ok"));
        }
        "HOME_ICON_RM" => {
            let position = params.id("pos")?;
            store.change_list(LIST, |items| {
                let position = at(items, position, "Can not delete home icon")?;
                items.remove(position);
                Ok(())
            })?;
            app.player.announce("update_home", json!({}));
            return Ok(Reply::Done("home", "ok"));
        }
        "HOME_ICON_SAVE" => (
            json!({
                "type": "icon",
                "name": params.filled("name")?,
                "ligature": params.text("ligature")?,
                "bgcolor": params.text("bgcolor")?,
                "color": params.text("color")?,
                "image": params.text("image")?,
                "cmd": params.filled("cmd")?,
                "options": params.texts("options")?,
            }),
            "Can not save home icon",
        ),
        "HOME_WIDGET_SCRIPT_SAVE" => (
            json!({
                "type": "widget_script",
                "name": params.filled("name")?,
                "refresh": params.number("refresh", 0, refresh())?,
                "size": params.filled("size")?,
                "script": params.filled("script")?,
                "arguments": scripts::arguments(params)?,
            }),
            "Can not save widget",
        ),
        "HOME_WIDGET_IFRAME_SAVE" => {
            let uri = params.filled("uri")?;
            if !uri.starts_with("https://") && !uri.starts_with("http://") {
                return Err(Problem::invalid("uri"));
            }
            let item = json!({
                "type": "widget_iframe",
                "name": params.filled("name")?,
                "refresh": params.number("refresh", 0, refresh())?,
                "size": params.filled("size")?,
                "uri": uri,
            });
            (item, "Can not save widget")
        }
        _ => return Ok(Reply::AskMympd),
    };
    let replace = params.flag("replace")?;
    let position = params.id("oldpos")?;
    store.change_list(LIST, |items| {
        if replace {
            let position = at(items, position, problem)?;
            items[position] = item;
        } else {
            items.push(item);
        }
        Ok(())
    })?;
    app.player.announce("update_home", json!({}));
    Ok(Reply::Done("home", "ok"))
}
