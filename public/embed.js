// The add-on a partner pastes into its own website, one line:
//   <script src="https://IKOI-HOME/embed.js" data-area="king-county-wa" defer></script>
// It adds a chat button in the corner. Tapping it opens Ikoi in a panel, for that area only.
// Nothing here reads or sends anything from the partner's page: the chat runs inside its
// own frame, on Ikoi's own address, so the partner's site never sees what people type.
(function () {
  var me = document.currentScript;
  if (!me || window.__ikoiAddOn) return;
  window.__ikoiAddOn = true;

  var home = new URL(me.src).origin;
  var area = (me.getAttribute('data-area') || '').replace(/[^a-z0-9-]/gi, '');
  var label = me.getAttribute('data-label') || 'Find help';
  var color = /^#[0-9a-f]{6}$/i.test(me.getAttribute('data-color') || '') ? me.getAttribute('data-color') : '#5b2a86';

  var css = document.createElement('style');
  css.textContent =
    '.ikoi-btn{position:fixed;right:20px;bottom:20px;z-index:2147483000;border:0;border-radius:999px;padding:14px 20px;' +
    'font:600 16px/1.2 system-ui,sans-serif;color:#fff;background:' + color + ';box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer}' +
    '.ikoi-btn:focus-visible{outline:3px solid #000;outline-offset:3px}' +
    '.ikoi-panel{position:fixed;right:20px;bottom:84px;z-index:2147483000;width:min(400px,calc(100vw - 40px));' +
    'height:min(640px,calc(100vh - 110px));border:1px solid #ccc;border-radius:14px;overflow:hidden;background:#fff;' +
    'box-shadow:0 8px 30px rgba(0,0,0,.3)}' +
    '.ikoi-panel[hidden]{display:none}.ikoi-panel iframe{width:100%;height:100%;border:0}' +
    '@media (max-width:480px){.ikoi-panel{right:0;bottom:0;width:100vw;height:100vh;border-radius:0}}';
  document.head.appendChild(css);

  var panel = document.createElement('div');
  panel.className = 'ikoi-panel';
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Chat: ' + label);

  var btn = document.createElement('button');
  btn.className = 'ikoi-btn';
  btn.type = 'button';
  btn.textContent = label;
  btn.setAttribute('aria-expanded', 'false');

  var frame = null;
  function open() {
    if (!frame) {   // load the chat only when someone asks for it
      frame = document.createElement('iframe');
      frame.title = label;
      frame.src = home + '/?area=' + encodeURIComponent(area);
      frame.setAttribute('allow', 'microphone; geolocation');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      panel.appendChild(frame);
    }
    panel.hidden = false;
    btn.textContent = 'Close';
    btn.setAttribute('aria-expanded', 'true');
    frame.focus();
  }
  function close() {
    panel.hidden = true;
    btn.textContent = label;
    btn.setAttribute('aria-expanded', 'false');
    btn.focus();
  }
  btn.addEventListener('click', function () { panel.hidden ? open() : close(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !panel.hidden) close(); });

  // Quick exit inside the chat: leave this whole page at once, and replace it in history so
  // "back" doesn't return here. Only Ikoi's own frame can ask for this.
  window.addEventListener('message', function (e) {
    if (e.origin === home && frame && e.source === frame.contentWindow && e.data === 'ikoi-quick-exit') {
      panel.remove();
      window.location.replace('https://www.google.com/search?q=weather');
    }
  });

  document.body.appendChild(panel);
  document.body.appendChild(btn);
})();
