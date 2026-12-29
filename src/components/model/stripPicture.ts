import type { Strip } from '../../lib/bimStrips';
import type { TilesViewer } from '../../viewer2/TilesViewer';

const WIDTH = 1280;
/** 토막마다 옆에서 맞춰 찍어 위에서 아래로 붙인 사진(JPEG data URL). 화면은 찍고 나서 원래 시점으로 돌려놓는다. */
export async function stripPicture(viewer: TilesViewer, strips: readonly Strip[], label: (s: Strip, k: number) => string, onStep: (k: number, n: number) => void): Promise<string> {
  const before = viewer.getView(), shots: { img: HTMLCanvasElement; text: string }[] = [];
  try {
    for (let k = 0; k < strips.length; k++) {
      onStep(k + 1, strips.length);
      const band = viewer.frameStrip(strips[k]);
      await viewer.settle(12000);
      const full = viewer.grab(), top = Math.max(0, Math.floor(band.top * full.height)), h = Math.max(1, Math.min(full.height, Math.ceil(band.bottom * full.height)) - top);
      const img = document.createElement('canvas');
      img.width = WIDTH; img.height = Math.max(1, Math.round((h * WIDTH) / full.width));
      const g = img.getContext('2d');
      if (!g) throw new Error('이미지를 만들지 못했습니다.');
      g.imageSmoothingQuality = 'high'; g.drawImage(full, 0, top, full.width, h, 0, 0, img.width, img.height);
      shots.push({ img, text: label(strips[k], k) });
    }
  } finally { viewer.setView(before, false); }
  const gap = 10, bar = 26, out = document.createElement('canvas');
  out.width = WIDTH; out.height = shots.reduce((s, x) => s + x.img.height + bar + gap, -gap);
  const g = out.getContext('2d');
  if (!g) throw new Error('이미지를 만들지 못했습니다.');
  g.fillStyle = '#fff'; g.fillRect(0, 0, out.width, out.height); g.textBaseline = 'middle'; g.font = '600 15px "Malgun Gothic","Apple SD Gothic Neo","Noto Sans KR",sans-serif';
  let y = 0;
  for (const s of shots) { g.fillStyle = '#eef1f6'; g.fillRect(0, y, WIDTH, bar); g.fillStyle = '#1f2937'; g.fillText(s.text, 10, y + bar / 2 + 1, WIDTH - 20); g.drawImage(s.img, 0, y + bar); y += bar + s.img.height + gap; }
  return out.toDataURL('image/jpeg', 0.86);
}
