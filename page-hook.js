/*
 * Runs in the page's own JavaScript world (manifest "world": "MAIN").
 * It observes only BOC's exchange quotation XHR/fetch calls and relays
 * their responses to the isolated content script. It never changes the
 * request, solves a CAPTCHA, or reads unrelated traffic.
 */
(function () {
  'use strict';

  if (window.__bocFxPageHookInstalled) return;
  window.__bocFxPageHookInstalled = true;

  const TARGET = /searchExchange\/searchMultipleExchangeByXian/i;
  const FLAG = '__bocFxHook';
  const ORIGIN = window.location.origin;

  function post(message) {
    try {
      window.postMessage({ [FLAG]: 1, ...message }, ORIGIN);
    } catch {
      // The page may be navigating away. Losing a late event is harmless.
    }
  }

  function asObject(value) {
    if (value && typeof value === 'object') return value;
    if (typeof value !== 'string') return null;
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function requestSummary(payload) {
    const body = asObject(payload) || {};
    const reqBody = asObject(body.reqBody) || body;
    return {
      pjrq: reqBody.pjrq == null ? '' : String(reqBody.pjrq),
      pjname: reqBody.pjname == null ? '' : String(reqBody.pjname),
    };
  }

  function responsePayload(raw) {
    if (raw && typeof raw === 'object') return { response: raw, parseError: '' };
    if (typeof raw !== 'string') {
      return { response: null, parseError: 'The bank returned a non-text response.' };
    }
    try {
      return { response: JSON.parse(raw), parseError: '' };
    } catch {
      return {
        response: null,
        parseError: `The bank returned a non-JSON response (${raw.slice(0, 160)}).`,
      };
    }
  }

  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function bocFxOpen(method, url) {
    try {
      this.__bocFxUrl = typeof url === 'string' ? url : String(url || '');
    } catch {
      // Keep the real open call untouched if a page object is unusual.
    }
    return nativeOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function bocFxSend(body) {
    const url = this.__bocFxUrl || '';
    if (!TARGET.test(url)) return nativeSend.apply(this, arguments);

    const request = requestSummary(body);
    let delivered = false;

    const deliver = (type, fields) => {
      if (delivered) return;
      delivered = true;
      post({ type, request, at: Date.now(), ...fields });
    };

    this.addEventListener('load', () => {
      let raw;
      try {
        raw = this.responseType && this.responseType !== 'text'
          ? this.response
          : this.responseText;
      } catch {
        raw = undefined;
      }
      const { response, parseError } = responsePayload(raw);
      deliver('query-response', {
        httpStatus: this.status,
        response,
        parseError,
      });
    }, { once: true });

    this.addEventListener('error', () => {
      deliver('query-error', { message: 'The bank request failed at the network or CORS layer.' });
    }, { once: true });

    this.addEventListener('timeout', () => {
      deliver('query-error', { message: 'The bank request timed out.' });
    }, { once: true });

    return nativeSend.apply(this, arguments);
  };

  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function bocFxFetch(input, init) {
      const url = typeof input === 'string'
        ? input
        : (input && typeof input.url === 'string' ? input.url : '');

      if (!TARGET.test(url)) return nativeFetch.apply(this, arguments);

      const request = requestSummary(init && init.body);
      return nativeFetch.apply(this, arguments).then((response) => {
        const clone = response.clone();
        clone.text().then((raw) => {
          const parsed = responsePayload(raw);
          post({
            type: 'query-response',
            request,
            at: Date.now(),
            httpStatus: response.status,
            response: parsed.response,
            parseError: parsed.parseError,
          });
        }).catch(() => {
          post({
            type: 'query-error',
            request,
            at: Date.now(),
            message: 'The bank response could not be read.',
          });
        });
        return response;
      });
    };
  }
})();
