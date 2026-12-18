// Random photo source (picsum.photos, CORS enabled). Photos are always WIDTH x HEIGHT.
// On error/timeout a procedural image is returned so the game still works offline.
const Photo = (() => {
  const WIDTH = 1200, HEIGHT = 800;

  async function load(timeoutMs = 10000) {
    const url = `https://picsum.photos/${WIDTH}/${HEIGHT}?random=${Date.now()}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(res.status);
      const blob = await res.blob();
      const img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = reject;
        im.src = URL.createObjectURL(blob);   // same-origin blob -> canvas stays readable
      });
      return img;
    } catch (e) {
      return fallback(WIDTH, HEIGHT);
    } finally {
      clearTimeout(timer);
    }
  }

  function fallback(w, h) {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const g = c.getContext("2d");
    const rnd = () => `hsl(${Math.random() * 360} ${Math.random() * 100}% ${20 + Math.random() * 60}%)`;
    g.fillStyle = rnd(); g.fillRect(0, 0, w, h);
    for (let i = 0; i < 18; i++) {
      const x = Math.random() * w, y = Math.random() * h, r = 60 + Math.random() * 260;
      const grd = g.createRadialGradient(x, y, 0, x, y, r);
      grd.addColorStop(0, rnd()); grd.addColorStop(1, "transparent");
      g.fillStyle = grd; g.fillRect(0, 0, w, h);
    }
    return c;
  }

  // Blur radius (px). Every photo starts at BLUR_DEFAULT; Picker.drawAutoBlur may raise it per photo.
  const BLUR_DEFAULT = 0, BLUR_MAX = 1;   // blur never goes above BLUR_MAX

  // Draw into ctx's canvas (resized to the image), blurred by `blur` px. The blurred pixels are
  // what the player sees AND what the target colour is read from. The sharp image is drawn first
  // so the blur's transparent fringe at the borders blends with real pixels instead of black.
  // Returns ImageData, replacing the image with a fallback if the canvas turned out tainted.
  function draw(img, ctx, blur = BLUR_DEFAULT) {
    const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    ctx.canvas.width = w; ctx.canvas.height = h;
    ctx.drawImage(img, 0, 0);
    blur = Math.max(0, Math.min(BLUR_MAX, blur));
    if (blur > 0) {
      ctx.filter = `blur(${blur}px)`;
      ctx.drawImage(img, 0, 0);
      ctx.filter = "none";
    }
    try { return ctx.getImageData(0, 0, w, h); }
    catch (e) { ctx.drawImage(fallback(w, h), 0, 0); return ctx.getImageData(0, 0, w, h); }
  }

  return { BLUR_DEFAULT, BLUR_MAX, load, draw };
})();
