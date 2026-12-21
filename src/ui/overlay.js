/* Overlay registry: Escape closes the first open layer in registration order (topmost first). */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const layers = [];

  function register(layer) {
    if (!layer || typeof layer.close !== 'function') return () => {};
    layers.push(layer);
    return () => {
      const idx = layers.indexOf(layer);
      if (idx >= 0) layers.splice(idx, 1);
    };
  }

  function closeTop() {
    for (const layer of layers) {
      const open = typeof layer.isOpen === 'function' ? layer.isOpen() : true;
      if (open) {
        layer.close();
        return true;
      }
    }
    return false;
  }

  AGS.ui.overlay = { register, closeTop };
})(globalThis.AGS = globalThis.AGS || {});
