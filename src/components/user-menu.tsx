import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Keyboard, LogOut, Menu, MonitorSmartphone, Settings } from 'lucide-react';
import { useState } from 'react';
import { accountQuery } from '../api/account';
import { CLASSIC_URL, LOGOUT_EVERYWHERE_URL, LOGOUT_URL } from '../config';
import { t } from '../i18n';
import { PageLink, pathTo } from '../lib/router';
import { applyTheme, savedTheme, THEMES } from '../lib/theme';
import { IconButton } from './icon-button';
import { KeyboardHelp } from './keyboard-help';

const itemClass = 'flex h-11 w-full items-center gap-3 rounded-lg px-3 text-sm hover:bg-surface';

export function UserMenu() {
  const { data: account } = useQuery(accountQuery);
  const [theme, setTheme] = useState(savedTheme);
  const [help, setHelp] = useState(false);
  const close = () => document.getElementById('user-menu')?.hidePopover();
  return (
    <>
      <IconButton icon={Menu} label={t.menu.open} popoverTarget="user-menu" />
      <div
        id="user-menu"
        popover="auto"
        className="fixed inset-auto top-14 right-4 m-0 w-64 rounded-xl border border-line bg-raised p-2 text-ink shadow-xl"
      >
        {account && <p className="truncate px-3 pt-2 text-xs text-muted">{t.menu.loggedInAs(account.name)}</p>}
        <fieldset className="mb-2 border-b border-line px-3 pt-2 pb-3">
          <legend className="float-left mb-2 text-xs text-muted">{t.menu.theme}</legend>
          <div className="clear-both flex gap-1 rounded-lg bg-surface p-1">
            {THEMES.map((option) => (
              <label
                key={option}
                className="flex-1 cursor-pointer rounded-md py-1.5 text-center text-xs has-checked:bg-raised has-checked:font-semibold has-checked:shadow-sm has-focus-visible:outline-2 has-focus-visible:outline-accent"
              >
                <input
                  type="radio"
                  name="theme"
                  className="sr-only"
                  checked={theme === option}
                  onChange={() => {
                    applyTheme(option);
                    setTheme(option);
                  }}
                />
                {t.menu.themes[option]}
              </label>
            ))}
          </div>
        </fieldset>
        <PageLink
          href={pathTo('settings')}
          className={itemClass}
          onClick={close}
        >
          <Settings size={18} aria-hidden /> {t.settings.title}
        </PageLink>
        <button
          type="button"
          className={`${itemClass} max-md:hidden`}
          onClick={() => {
            close();
            setHelp(true);
          }}
        >
          <Keyboard size={18} aria-hidden /> {t.keyboard.title}
        </button>
        <a href={CLASSIC_URL} className={itemClass}>
          <ExternalLink size={18} aria-hidden /> {t.menu.classic}
        </a>
        <form method="post" action={LOGOUT_URL}>
          <button className={itemClass}>
            <LogOut size={18} aria-hidden /> {t.menu.logOut}
          </button>
        </form>
        <form method="post" action={LOGOUT_EVERYWHERE_URL}>
          <button className={itemClass}>
            <MonitorSmartphone size={18} aria-hidden /> {t.menu.logOutEverywhere}
          </button>
        </form>
      </div>
      {help && <KeyboardHelp onClose={() => setHelp(false)} />}
    </>
  );
}
