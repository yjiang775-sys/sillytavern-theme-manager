(() => {
    'use strict';

    const host = window.parent;
    const doc = host.document;
    const singleton = '__lukerSettingsHeaderFoldV01';
    const storageKey = 'luker_settings_header_folded_v01';
    const previous = host[singleton];
    if (typeof previous === 'function') previous();

    let button;
    let style;
    let settings;
    let observer;
    let disposed = false;
    let folded = host.matchMedia('(max-width: 720px)').matches;
    try {
        const saved = host.localStorage.getItem(storageKey);
        if (saved !== null) folded = saved === 'true';
    } catch (_) { /* 无法保存时，本次会话仍可折叠。 */ }

    function render() {
        settings.classList.toggle('lsh-folded', folded);
        button.title = folded ? '展开设置头部' : '收起设置头部';
        button.setAttribute('aria-label', button.title);
        button.setAttribute('aria-expanded', String(!folded));
        button.innerHTML = '<i class="fa-solid fa-chevron-' + (folded ? 'down' : 'up') + '" aria-hidden="true"></i>';
    }

    function mount() {
        settings = doc.querySelector('#user-settings-block');
        const heading = settings?.querySelector('.luker-us-header h3');
        if (!heading) return false;

        style = doc.createElement('style');
        style.id = 'lsh-fold-style';
        style.textContent = `
            #lsh-fold-toggle {
                display: inline-flex; align-items: center; justify-content: center;
                flex: 0 0 38px; width: 38px; height: 38px; min-width: 38px; min-height: 38px;
                margin: 0 0 0 8px; padding: 0; font-size: 16px; color: inherit;
                background: transparent; border: 1px solid var(--SmartThemeBorderColor, currentColor);
                border-radius: 7px; cursor: pointer;
            }
            #lsh-fold-toggle:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
            #user-settings-block.lsh-folded .luker-us-header [name="UserSettingsRowTwo"],
            #user-settings-block.lsh-folded :is(#UI-language-block, #version_display, #luker_update_controls) { display: none !important; }
            #user-settings-block.lsh-folded [name="userSettingsRowOne"] > :first-child,
            #user-settings-block.lsh-folded .luker-us-header h3 { flex: 1; min-width: 0; }
            #user-settings-block.lsh-folded .luker-us-header h3 + #lsh-fold-toggle { margin-left: auto; }
            #user-settings-block.lsh-folded .luker-us-header { padding-block: 5px; }
        `;
        doc.head.appendChild(style);
        button = doc.createElement('button');
        button.id = 'lsh-fold-toggle';
        button.type = 'button';
        button.setAttribute('aria-controls', 'UI-language-block version_display luker_update_controls account_controls settingsSearch');
        button.addEventListener('click', () => {
            folded = !folded;
            try { host.localStorage.setItem(storageKey, String(folded)); } catch (_) { /* 保留会话状态。 */ }
            render();
        });
        heading.after(button);
        render();
        return true;
    }

    function cleanup() {
        if (disposed) return;
        disposed = true;
        observer?.disconnect();
        button?.remove();
        style?.remove();
        settings?.classList.remove('lsh-folded');
        window.removeEventListener('pagehide', cleanup);
        if (host[singleton] === cleanup) delete host[singleton];
    }

    host[singleton] = cleanup;
    window.addEventListener('pagehide', cleanup, { once: true });
    if (!mount()) {
        observer = new host.MutationObserver(() => {
            if (mount()) observer.disconnect();
        });
        observer.observe(doc.documentElement, { childList: true, subtree: true });
    }
})();
