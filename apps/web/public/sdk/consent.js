(function (global) {
  'use strict';

  var config = null;
  var bannerEl = null;

  function req(path, opts) {
    var url = config.apiBaseUrl.replace(/\/+$/, '') + path;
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

  function removeBanner() {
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
      if (typeof config.onUpdate === 'function') {
        config.onUpdate(result);
      }
      return result;
    });
  }

  function renderBanner(activeNotice, purposes) {
    removeBanner();
    var consentPurposes = (purposes || []).filter(function (p) {
      return String(p.legalBasis).toUpperCase() === 'CONSENT' &&
        (!activeNotice || !activeNotice.purposeIds || activeNotice.purposeIds.indexOf(p.id) !== -1);
    });
    if (consentPurposes.length === 0) return;

    var wrap = document.createElement('div');
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-label', 'Privacy consent banner');
    wrap.style.cssText =
      'position:fixed;bottom:16px;right:16px;left:16px;max-width:720px;margin:0 auto;background:#ffffff;border:1px solid #cbd5e1;border-radius:12px;padding:16px 20px;box-shadow:0 12px 32px rgba(15,23,42,0.16);z-index:9999;font-family:system-ui,-apple-system,sans-serif;color:#0f172a;';

    var title = document.createElement('div');
    title.style.cssText = 'font-size:14px;font-weight:700;margin-bottom:6px;';
    title.textContent = (activeNotice && activeNotice.title) || 'Your Privacy Choices';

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

    btnRow.appendChild(
      mkBtn('Accept All', 'background:#0f6e6a;color:#fff;border:1px solid #0f6e6a;', function () {
        captureDecisions(
          consentPurposes.map(function (p) { return { code: p.code, action: 'GRANT' }; }),
        );
      }),
    );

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

    wrap.appendChild(title);
    wrap.appendChild(body);
    wrap.appendChild(btnRow);
    document.body.appendChild(wrap);
    bannerEl = wrap;
  }

  var OMNiConsent = {
    init: function (opts) {
      config = Object.assign({ noticeVersion: 1, channel: 'WEB_SDK' }, opts || {});
      return Promise.all([
        req('/v1/consent/notices/active' + (config.language ? '?lang=' + encodeURIComponent(config.language) : '')),
        req('/v1/consent/state?subjectToken=' + encodeURIComponent(config.subjectToken)),
      ]).then(function (pair) {
        var activeData = pair[0];
        var stateData = pair[1];
        if (activeData && activeData.activeNotice && activeData.activeNotice.version) {
          config.noticeVersion = activeData.activeNotice.version;
        }
        var hasDecisions = stateData && stateData.states && stateData.states.length > 0;
        if (!hasDecisions || config.alwaysShowBanner) {
          renderBanner(activeData.activeNotice, activeData.purposes);
        }
        return { activeNotice: activeData.activeNotice, purposes: activeData.purposes, states: stateData.states };
      });
    },
    capture: captureDecisions,
    openPreferences: function () {
      if (!config || !config.preferenceCentreUrl || !config.subjectToken) {
        throw new Error('preferenceCentreUrl and subjectToken are required to open preferences.');
      }
      var sep = config.preferenceCentreUrl.indexOf('?') === -1 ? '?' : '&';
      var url = config.preferenceCentreUrl + sep + 'token=' + encodeURIComponent(config.subjectToken);
      global.open(url, '_blank', 'noopener,noreferrer');
    },
  };

  global.OMNiConsent = OMNiConsent;
})(typeof window !== 'undefined' ? window : this);
