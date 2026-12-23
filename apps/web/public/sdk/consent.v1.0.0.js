(function (global) {
  'use strict';

  var SDK_VERSION = '1.0.0';
  var config = null;
  var bannerEl = null;
  var changeListeners = [];
  var lastBranding = null;

  function isSafeHexColor(raw) {
    return typeof raw === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : '#0f6e6a';
  }

  function isSafeLogoDataUri(raw) {
    return typeof raw === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(raw);
  }

  function isSafeHref(raw) {
    return typeof raw === 'string' && /^(https?:\/\/|mailto:)/i.test(raw) && !/[\s<>"]/.test(raw);
  }

  function notifyChange(payload) {
    if (config && typeof config.onChange === 'function') {
      try { config.onChange(payload); } catch (_e) {}
    }
    if (config && typeof config.onUpdate === 'function') {
      try { config.onUpdate(payload); } catch (_e) {}
    }
    for (var i = 0; i < changeListeners.length; i++) {
      try { changeListeners[i](payload); } catch (_e) {}
    }
  }

  function req(path, opts) {
    var url = String(config.apiBaseUrl || '').replace(/\/+$/, '') + path;
    var headers = Object.assign(
      {
        'Content-Type': 'application/json',
        'X-API-Key': config.publishableKey,
      },
      (opts && opts.headers) || {},
    );
    return fetch(url, Object.assign({}, opts || {}, { headers: headers })).then(function (r) {
      if (!r.ok) {
        return r.json().catch(function () { return {}; }).then(function (e) {
          throw new Error(e.message || 'Consent request failed (' + r.status + ')');
        });
      }
      return r.json();
    });
  }

  function onEscClose(ev) {
    if (ev && ev.key === 'Escape') {
      removeBanner();
    }
  }

  function removeBanner() {
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', onEscClose);
    }
    if (bannerEl && bannerEl.parentNode) {
      bannerEl.parentNode.removeChild(bannerEl);
      bannerEl = null;
    }
  }

  function captureDecisions(decisions) {
    return req('/v1/consent/capture', {
      method: 'POST',
      body: JSON.stringify({
        subjectToken: config.subjectToken,
        purposes: decisions,
        noticeVersion: config.noticeVersion,
        channel: config.channel || 'WEB_SDK',
      }),
    }).then(function (result) {
      removeBanner();
      notifyChange({ type: 'captured', decisions: decisions, result: result });
      return result;
    });
  }

  function renderBanner(activeNotice, purposes, branding) {
    removeBanner();
    var consentPurposes = (purposes || []).filter(function (p) {
      return String(p.legalBasis).toUpperCase() === 'CONSENT' &&
        (!activeNotice || !activeNotice.purposeIds || activeNotice.purposeIds.indexOf(p.id) !== -1);
    });
    if (consentPurposes.length === 0) return;

    var primaryColor = isSafeHexColor(branding && branding.primaryColor);

    var wrap = document.createElement('div');
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'false');
    wrap.setAttribute('aria-label', 'Privacy consent banner');
    wrap.setAttribute('data-omni-consent-banner', 'true');
    wrap.style.cssText =
      'position:fixed;bottom:16px;right:16px;left:16px;max-width:720px;margin:0 auto;background:#ffffff;border:1px solid #cbd5e1;border-top:4px solid ' +
      primaryColor +
      ';border-radius:12px;padding:16px 20px;box-shadow:0 12px 32px rgba(15,23,42,0.16);z-index:9999;font-family:system-ui,-apple-system,sans-serif;color:#0f172a;';

    var headerRow = document.createElement('div');
    headerRow.style.cssText = 'display:flex;align-items:center;gap:10px;margin-bottom:6px;';
    if (branding && isSafeLogoDataUri(branding.logoDataUri)) {
      var img = document.createElement('img');
      img.src = branding.logoDataUri;
      img.alt = 'Organization logo';
      img.style.cssText = 'height:28px;max-width:100px;object-fit:contain;';
      headerRow.appendChild(img);
    }

    var title = document.createElement('div');
    title.style.cssText = 'font-size:14px;font-weight:700;';
    title.textContent = (activeNotice && activeNotice.title) || 'Your Privacy Choices';
    headerRow.appendChild(title);

    var body = document.createElement('p');
    body.style.cssText = 'font-size:12px;line-height:1.5;color:#475569;margin:0 0 12px 0;';
    body.textContent =
      (activeNotice && activeNotice.text) ||
      'Choose which data processing purposes you wish to permit.';

    var btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;';

    function mkBtn(label, css, handler) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = css + 'padding:8px 14px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;';
      b.addEventListener('click', handler);
      return b;
    }

    var acceptBtn = mkBtn(
      'Accept All',
      'background:' + primaryColor + ';color:#fff;border:1px solid ' + primaryColor + ';',
      function () {
        captureDecisions(
          consentPurposes.map(function (p) { return { code: p.code, action: 'GRANT' }; }),
        );
      },
    );
    btnRow.appendChild(acceptBtn);

    btnRow.appendChild(
      mkBtn('Reject Optional', 'background:#fff;color:#991b1b;border:1px solid #fca5a5;', function () {
        captureDecisions(
          consentPurposes.map(function (p) {
            return { code: p.code, action: p.required ? 'GRANT' : 'DENY' };
          }),
        );
      }),
    );

    btnRow.appendChild(
      mkBtn('Manage Preferences', 'background:#f8fafc;color:#0f172a;border:1px solid #cbd5e1;', function () {
        OMNiConsent.openPreferences();
      }),
    );

    wrap.appendChild(headerRow);
    wrap.appendChild(body);
    wrap.appendChild(btnRow);

    if (branding && (branding.contactText || branding.grievanceText || (branding.footerLinks && branding.footerLinks.length))) {
      var footer = document.createElement('div');
      footer.style.cssText = 'margin-top:10px;padding-top:8px;border-top:1px solid #e2e8f0;font-size:11px;color:#475569;display:flex;flex-wrap:wrap;gap:10px;';
      if (branding.contactText) {
        var c = document.createElement('span');
        c.textContent = String(branding.contactText);
        footer.appendChild(c);
      }
      if (branding.grievanceText) {
        var g = document.createElement('span');
        g.textContent = String(branding.grievanceText);
        footer.appendChild(g);
      }
      var links = branding.footerLinks || [];
      for (var j = 0; j < links.length; j++) {
        var item = links[j];
        if (!item || !isSafeHref(item.url)) continue;
        var a = document.createElement('a');
        a.href = item.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = String(item.label || item.url);
        a.style.cssText = 'color:' + primaryColor + ';text-decoration:underline;font-weight:600;';
        footer.appendChild(a);
      }
      wrap.appendChild(footer);
    }

    document.body.appendChild(wrap);
    document.addEventListener('keydown', onEscClose);
    bannerEl = wrap;
    if (typeof acceptBtn.focus === 'function') {
      acceptBtn.focus();
    }
  }

  function bindReopenElements(selector) {
    if (typeof document === 'undefined') return;
    var els = document.querySelectorAll(selector || '[data-omni-reopen-preferences]');
    for (var i = 0; i < els.length; i++) {
      (function (el) {
        if (el.getAttribute('data-omni-bound') === 'true') return;
        el.setAttribute('data-omni-bound', 'true');
        el.setAttribute('role', el.tagName === 'BUTTON' || el.tagName === 'A' ? el.getAttribute('role') || '' : 'button');
        el.addEventListener('click', function (ev) {
          ev.preventDefault();
          OMNiConsent.openPreferences();
        });
      })(els[i]);
    }
  }

  function readDataAttributes() {
    if (typeof document === 'undefined') return null;
    var script = document.currentScript || document.querySelector('script[data-publishable-key][data-api-base-url]');
    if (!script) return null;
    var ds = script.dataset || {};
    if (!ds.apiBaseUrl || !ds.publishableKey) return null;
    return {
      apiBaseUrl: ds.apiBaseUrl,
      publishableKey: ds.publishableKey,
      subjectToken: ds.subjectToken || undefined,
      preferenceCentreUrl: ds.preferenceCentreUrl || undefined,
      language: ds.language || undefined,
      channel: ds.channel || 'WEB_SDK',
      alwaysShowBanner: ds.alwaysShowBanner === 'true',
      autoInit: ds.autoInit === 'true',
      reopenSelector: ds.reopenSelector || '[data-omni-reopen-preferences]',
    };
  }

  var OMNiConsent = {
    version: SDK_VERSION,
    onChange: function (cb) {
      if (typeof cb !== 'function') return function () {};
      changeListeners.push(cb);
      return function () {
        changeListeners = changeListeners.filter(function (fn) { return fn !== cb; });
      };
    },
    init: function (opts) {
      config = Object.assign({ noticeVersion: 1, channel: 'WEB_SDK' }, opts || {});
      if (typeof config.onChange === 'function' && changeListeners.indexOf(config.onChange) === -1) {
        // Keep listener invoked through config.onChange inside notifyChange
      }
      var langQuery = config.language ? '?lang=' + encodeURIComponent(config.language) : '';
      return Promise.all([
        req('/v1/consent/notices/active' + langQuery),
        req('/v1/consent/state?subjectToken=' + encodeURIComponent(config.subjectToken)),
      ]).then(function (pair) {
        var activeData = pair[0];
        var stateData = pair[1];
        lastBranding = (activeData && activeData.branding) || null;
        if (activeData && activeData.activeNotice && activeData.activeNotice.version) {
          config.noticeVersion = activeData.activeNotice.version;
        }
        var hasDecisions = stateData && stateData.states && stateData.states.length > 0;
        if (!hasDecisions || config.alwaysShowBanner) {
          renderBanner(activeData.activeNotice, activeData.purposes, lastBranding);
        }
        bindReopenElements(config.reopenSelector);
        return {
          version: SDK_VERSION,
          activeNotice: activeData.activeNotice,
          purposes: activeData.purposes,
          states: stateData.states,
          branding: lastBranding,
        };
      });
    },
    capture: captureDecisions,
    mountReopenLink: function (targetOrSelector, label) {
      if (typeof document === 'undefined') return null;
      var container = typeof targetOrSelector === 'string'
        ? document.querySelector(targetOrSelector)
        : targetOrSelector;
      if (!container) return null;
      var a = document.createElement('a');
      a.href = '#consent-preferences';
      a.textContent = label || 'Reopen Privacy Preferences';
      a.setAttribute('data-omni-reopen-preferences', 'true');
      a.style.cssText = 'color:' + isSafeHexColor(lastBranding && lastBranding.primaryColor) + ';text-decoration:underline;font-size:12px;cursor:pointer;';
      a.addEventListener('click', function (ev) {
        ev.preventDefault();
        OMNiConsent.openPreferences();
      });
      container.appendChild(a);
      return a;
    },
    openPreferences: function () {
      if (!config || !config.preferenceCentreUrl || !config.subjectToken) {
        throw new Error('preferenceCentreUrl and subjectToken are required to open preferences.');
      }
      var sep = config.preferenceCentreUrl.indexOf('?') === -1 ? '?' : '&';
      var url = config.preferenceCentreUrl + sep + 'token=' + encodeURIComponent(config.subjectToken);
      global.open(url, '_blank', 'noopener,noreferrer');
    },
    closeBanner: removeBanner,
  };

  global.OMNiConsent = OMNiConsent;

  var attrCfg = readDataAttributes();
  if (attrCfg && attrCfg.autoInit && attrCfg.subjectToken) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () {
        OMNiConsent.init(attrCfg);
      });
    } else {
      OMNiConsent.init(attrCfg);
    }
  } else if (attrCfg) {
    config = Object.assign({ noticeVersion: 1, channel: 'WEB_SDK' }, attrCfg);
    if (typeof document !== 'undefined') {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () {
          bindReopenElements(attrCfg.reopenSelector);
        });
      } else {
        bindReopenElements(attrCfg.reopenSelector);
      }
    }
  }
})(typeof window !== 'undefined' ? window : this);
