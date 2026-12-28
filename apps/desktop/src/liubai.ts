import type { DesktopScene } from "@quiver/ui/desktop-widget";

const wenkai = '"LXGW WenKai", "霞鹜文楷", "Microsoft YaHei UI", sans-serif';
const numerals =
  '"Segoe UI Variable Display Light", "Segoe UI Light", "Segoe UI", sans-serif';
const days = "日一二三四五六";
const two = (n: number) => String(n).padStart(2, "0");

function tile(width: number, height: number, scale: number, light: boolean) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const c = canvas.getContext("2d", { willReadFrequently: true })!;
  c.scale(scale, scale);
  c.fillStyle = c.strokeStyle = light ? "#fffef9" : "#161b20";
  c.shadowColor = light ? "rgba(0, 0, 0, 0.72)" : "rgba(255,255,255,0.78)";
  c.shadowBlur = 4 * scale;
  c.shadowOffsetY = light ? scale : 0;
  c.lineCap = "round";

  function text(
    value: string,
    x: number,
    y: number,
    size: number,
    alpha = 1,
    max = width - x - 14,
    font = wenkai,
  ) {
    c.globalAlpha = alpha;
    c.font = size + "px " + font;
    const clean = value.replace(/\s+/g, " ").trim();
    let label = clean;
    if (c.measureText(clean).width > max) {
      const letters = Array.from(clean).slice(0, 120);
      while (
        letters.length &&
        c.measureText(letters.join("") + "…").width > max
      )
        letters.pop();
      label = letters.join("") + "…";
    }
    c.fillText(label, x, y);
  }

  function line(x: number, y: number, end: number, opacity = 0.55) {
    c.globalAlpha = opacity;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(end, y);
    c.stroke();
  }

  function dot(x: number, y: number, radius: number, fill: boolean) {
    c.globalAlpha = 0.95;
    c.beginPath();
    c.arc(x, y, radius, 0, Math.PI * 2);
    if (fill) c.fill();
    else c.stroke();
  }
  return { canvas, c, text, line, dot };
}

// No DOM screenshot, wallpaper access or image file. Only three compact RGBA
// buffers cross the bridge, and privacy mode omits both content tiles entirely.
export function renderLiubai(view: DesktopScene, now: Date, scale: number) {
  const clock = tile(304, 174, scale, view.light);
  const { c } = clock;
  const hours = two(now.getHours());
  const minutes = two(now.getMinutes());
  c.textAlign = "center";
  clock.text(hours + ":" + minutes, 152, 88, 94, 1, 280, numerals);
  const date =
    now.getMonth() +
    1 +
    " 月 " +
    now.getDate() +
    " 日    ·    星期" +
    days[now.getDay()];
  clock.text(date, 152, 122, 19, 0.96, 282);

  // A fine horizon with a moving point, from local midnight to midnight.
  const progress = (now.getHours() * 60 + now.getMinutes()) / 1440;
  const x = 44 + progress * 216;
  clock.line(44, 151, 260, 0.4);
  clock.line(44, 151, x, 0.9);
  clock.dot(x, 151, 3.6, true);
  const tiles = [clock.canvas];
  if (view.private) return tiles;

  const list = tile(382, 186, scale, view.light);
  list.text(view.tasks.length ? view.heading : "今日", 16, 33, 19);
  list.line(111, 27, 162);
  if (view.count) list.text(two(view.count), 174, 33, 17, 0.88, 60, numerals);
  if (view.focus) list.text(view.focus, 238, 33, 16, 0.98);
  if (!view.tasks.length) list.text("暂无待办", 16, 82, 21, 0.85);
  view.tasks.forEach((t, i) => {
    const y = 80 + i * 42;
    list.dot(22, y - 7, 4.6, false);
    list.text(t, 44, y, 22);
  });
  tiles.push(list.canvas);

  const project = tile(442, 126, scale, view.light);
  if (view.project) {
    project.line(16, 23, 46, 0.9);
    project.text(view.step ? "继续上次工作" : "当前项目", 58, 29, 16, 0.86);
    project.text(view.project, 15, 70, 30);
    if (view.step) project.text(view.step, 16, 106, 19, 0.92);
  } else {
    const monday = (now.getDay() + 6) % 7;
    for (let i = 0; i < 7; i++) {
      const d = new Date(now);
      d.setDate(now.getDate() + i - monday);
      const x = 32 + i * 53;
      project.c.textAlign = "center";
      project.text(days[d.getDay()], x, 42, 15, 0.8);
      project.text(two(d.getDate()), x, 80, 24, 1, 54, numerals);
      if (i === monday) project.dot(x, 97, 3, true);
    }
  }
  tiles.push(project.canvas);
  return tiles;
}

function encode(tiles: HTMLCanvasElement[]) {
  const bytes = new Uint8Array(
    4 + tiles.reduce((n, t) => n + 8 + t.width * t.height * 4, 0),
  );
  const header = new DataView(bytes.buffer);
  header.setUint32(0, tiles.length === 1 ? 1 : 0, true);
  let i = 4;
  for (const tile of tiles) {
    header.setUint32(i, tile.width, true);
    header.setUint32(i + 4, tile.height, true);
    const pixels = tile
      .getContext("2d")!
      .getImageData(0, 0, tile.width, tile.height).data;
    bytes.set(pixels, i + 8);
    i += pixels.length + 8;
  }
  return bytes;
}

export function createScenePublisher(
  send: (pixels: Uint8Array) => Promise<void>,
) {
  let last = "";
  return (view: DesktopScene | null) => {
    if (!view) {
      last = "";
      return;
    }
    const now = new Date();
    const scale = view.scale ?? Math.min(
      3,
      window.devicePixelRatio *
        Math.min(1, screen.availWidth / 1030, screen.availHeight / 620),
    );
    const key = JSON.stringify([
      view,
      Math.floor(now.getTime() / 60000),
      now.getTimezoneOffset(),
      scale,
    ]);
    if (last === key) return;
    last = key;
    try {
      void send(encode(renderLiubai(view, now, scale))).catch(() => {
        last = "";
      });
    } catch {
      last = "";
    }
  };
}
