/**
 * 신엔진 시험(D41) — WGSL 셰이더. 그림 한 장은 이렇게 나온다(모두 그래픽 칩에서, 매 장 새로):
 *   ① 쪽 고르기(PAGES): 이 거리에서 너무 고운 쪽·화면 밖 쪽을 통째로 건너뛴다 → 64개씩 묶은 덩어리 목록
 *   ② 덩어리 고르기(EARLY): 단계(화면 오차)·화면 밖·단면 → 후보. 지난 그림에서 보였던 것은 바로 그린다 + 지형
 *   ③ 지금 깊이로 「가장 먼 깊이」 피라미드(HZB) → 남은 후보를 하나씩 대 보고(LATE), 새로 드러난 것을 같은 그림에 마저 그린다
 *   그래서 카메라가 어디로 뛰어도 늦게 뜨는 덩어리가 없고, 가려진 것(산 속 터널 등)은 그리지 않는다.
 *   ④ 그릴 덩어리의 삼각형 번호를 계산 단계에서 펼쳐(EXPAND) 꼭짓점마다 한 번만 계산한다.
 *   투명 부재는 수가 적어 엔진이 같은 규칙으로 골라 먼 것부터 줄 세운다 — 섞이는 순서가 늘 같아 깜빡이지 않는다.
 * 덩어리 기록 21단어(format.ts 가 작업자에서 만든다):
 *   0-3 화면 밖 제외 구 · 4-8 자기 단계 구+오차 · 9-13 부모 단계 구+오차 · 14 더 고운 단계 쪽(전역, 없음 0xFFFFFFFF)
 *   15 꼭짓점 시작 · 16 삼각형 시작 · 17 꼭짓점 수<<11 | 삼각형 수<<19 | 투명<<27 · 18 색번호표 시작 · 19-20 상자(구 안에서 8비트씩)
 * 좌표: 타일셋(Z 위). 그릴 때는 카메라 기준(카메라 위치를 뺀 값)이라 수 km 떨어져도 떨리지 않는다.
 * 깊이: reversed-Z(가까울수록 1) + float32 — 셰이더가 깊이를 직접 쓰지 않아 「가려진 면 안 칠하기」가 그대로 동작한다.
 */

export const FRAME_WGSL = /* wgsl */`
struct Frame {
  viewProj: mat4x4f,
  camPos: vec4f,      // 절대 위치(타일셋, m) · w = 화소/m 환산(높이/2 ÷ tan(시야/2))
  params: vec4f,      // x = 허용 화면 오차(px) · y = 가까운 면(m) · z, w = 화면 크기(px)
  planes: array<vec4f, 5>,
  counts: vec4u,      // x = 쪽 칸 수 · y = 그릴 목록 한쪽 크기(덩어리) · z = 1 이면 가림 제외 켬 · w = 삼각형 번호 칸 수(불투명)
  clip: array<vec4f, 6>, // 단면 평면(카메라 기준): dot(xyz, rel) + w >= 0 인 쪽만 남는다
  clipInfo: vec4u,    // x = 단면 평면 수 · y = 삼각형 번호 칸 수(투명) · z = 깊이 피라미드 단계 수
  explode: vec4f,     // 분해: xyz = 중심(타일셋, m) · w = 배율(0 이면 끔) — 부재를 상자 중심 방향으로 벌린다
};
@group(0) @binding(0) var<uniform> frame: Frame;

/** 단면에 잘려 나간 쪽이면 true(카메라 기준 위치). */
fn clipped(rel: vec3f) -> bool {
  for (var i = 0u; i < frame.clipInfo.x; i++) {
    let p = frame.clip[i];
    if (dot(p.xyz, rel) + p.w < 0.0) { return true; }
  }
  return false;
}
`;

/** 계산 단계들이 함께 쓰는 셈틀(그림마다 0 으로). */
const COUNTERS_WGSL = /* wgsl */`
struct Counters {
  chunks: atomic<u32>,     // 고른 쪽의 64개 묶음 수
  cands: atomic<u32>,      // 단계·화면을 통과한 덩어리(가림 시험 전)
  early: atomic<u32>,      // 먼저 그리는 덩어리
  earlyIdx: atomic<u32>,   //   그 삼각형 번호 수
  late: atomic<u32>,       // 새로 드러나 마저 그리는 덩어리
  lateIdx: atomic<u32>,
  glass: atomic<u32>,      // 투명(엔진이 먼 것부터 줄 세워 미리 적어 둔다)
  glassIdx: atomic<u32>,
  over: atomic<u32>,       // 1 = 칸이 모자라 빠뜨림(다음 그림에 칸을 늘린다)
  lateFirst: u32,          // 마저 그리는 것의 번호 시작 칸
};
`;
const W_WGSL = /* wgsl */`
const W = 21u;
fn projErr(c: vec3f, r: f32, e: f32) -> f32 {
  let d = max(length(c - frame.camPos.xyz) - r, frame.params.y);
  return e * frame.camPos.w / d;
}
`;

/** ① 쪽(덩어리 256개까지 묶음) 단위로 먼저 거른다 — 전체를 띄워 두어도 매 장 훑는 양이 적게. */
export const PAGES_WGSL = /* wgsl */`
${FRAME_WGSL}
${COUNTERS_WGSL}
${W_WGSL}
struct Page { lo: vec3f, start: u32, hi: vec3f, count: u32, parent: vec4f, err: f32, a: f32, b: f32, c: f32 };
@group(0) @binding(1) var<storage, read> pages: array<Page>;
@group(0) @binding(2) var<storage, read_write> counters: Counters;
@group(0) @binding(3) var<storage, read_write> chunks: array<u32>;

fn outside(n: vec4f, c: vec3f, h: vec3f) -> bool { return dot(n.xyz, c) + n.w < -dot(abs(n.xyz), h) - 0.01; }

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= frame.counts.x) { return; }
  let p = pages[gid.x];
  if (p.count == 0u) { return; }
  // 이 쪽의 가장 거친 덩어리도 이 거리에선 부모로 충분하면 볼 것이 없다.
  if (projErr(p.parent.xyz, p.parent.w, p.err) * 1.0001 <= frame.params.x) { return; }
  if (frame.explode.w == 0.0) {
    let c = (p.lo + p.hi) * 0.5 - frame.camPos.xyz;
    let h = (p.hi - p.lo) * 0.5;
    for (var i = 0u; i < 5u; i++) { if (outside(frame.planes[i], c, h)) { return; } }
    for (var i = 0u; i < frame.clipInfo.x; i++) { if (outside(frame.clip[i], c, h)) { return; } }
  }
  let n = (p.count + 63u) / 64u;
  let at = atomicAdd(&counters.chunks, n);
  if (at + n > arrayLength(&chunks)) { atomicStore(&counters.over, 1u); return; }
  for (var i = 0u; i < n; i++) { chunks[at + i] = (p.start + i * 64u) | ((min(64u, p.count - i * 64u) - 1u) << 24u); }
}
`;

/** ② 덩어리 고르기. 지난 그림에서 보인 것은 바로 그릴 목록에, 모두 후보 목록에. */
export const EARLY_WGSL = /* wgsl */`
${FRAME_WGSL}
${COUNTERS_WGSL}
${W_WGSL}
@group(0) @binding(1) var<storage, read> clusters: array<u32>;
@group(0) @binding(2) var<storage, read> resident: array<u32>;
@group(0) @binding(3) var<storage, read> chunks: array<u32>;
@group(0) @binding(4) var<storage, read_write> counters: Counters;
@group(0) @binding(5) var<storage, read_write> cands: array<u32>;
@group(0) @binding(6) var<storage, read> seen: array<u32>;
@group(0) @binding(7) var<storage, read_write> list: array<vec2u>;

fn f(i: u32) -> f32 { return bitcast<f32>(clusters[i]); }

@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) li: u32) {
  let ch = chunks[wg.x];
  if (li > (ch >> 24u)) { return; }
  let s = (ch & 0xFFFFFFu) + li;
  let b = s * W;
  // 단계 고르기: 부모 단계가 이 거리에서 너무 거칠고(> 기준), 자기보다 고운 단계가 없거나 필요 없을 때만 그린다.
  if (projErr(vec3f(f(b + 9u), f(b + 10u), f(b + 11u)), f(b + 12u), f(b + 13u)) <= frame.params.x) { return; }
  let rp = clusters[b + 14u];
  if (rp != 0xFFFFFFFFu && projErr(vec3f(f(b + 4u), f(b + 5u), f(b + 6u)), f(b + 7u), f(b + 8u)) > frame.params.x
    && ((resident[rp >> 5u] >> (rp & 31u)) & 1u) == 1u) { return; }
  let info = clusters[b + 17u];
  let tris = (info >> 19u) & 0xFFu;
  // 빈 덩어리(지워진 묶음 자리 표시 — 쪽 요청용)와, 엔진이 먼 것부터 줄 세워 따로 넘기는 투명 부재는 여기서 고르지 않는다.
  if (tris == 0u || ((info >> 27u) & 1u) == 1u) { return; }
  let c = vec3f(f(b), f(b + 1u), f(b + 2u)) - frame.camPos.xyz;
  let r = f(b + 3u);
  if (frame.explode.w == 0.0) {
    for (var i = 0u; i < 5u; i++) { let p = frame.planes[i]; if (dot(p.xyz, c) + p.w < -r) { return; } }
    for (var i = 0u; i < frame.clipInfo.x; i++) { let p = frame.clip[i]; if (dot(p.xyz, c) + p.w < -r) { return; } }
  }
  let k = atomicAdd(&counters.cands, 1u);
  if (k >= arrayLength(&cands)) { atomicStore(&counters.over, 1u); return; }
  cands[k] = s;
  if (seen[s] != 0u) {
    let n = tris * 3u;
    let first = atomicAdd(&counters.earlyIdx, n);
    let e = atomicAdd(&counters.early, 1u);
    if (first + n > frame.counts.w || e >= frame.counts.y) { atomicStore(&counters.over, 1u); return; }
    list[e] = vec2u(s, first);
  }
}
`;

/** ③ 후보마다 깊이 피라미드와 비교: 보이면 표시를 켜고, 아직 안 그린 것은 이번 그림에 마저 그린다. */
export const LATE_WGSL = /* wgsl */`
${FRAME_WGSL}
${COUNTERS_WGSL}
@group(0) @binding(1) var<storage, read> clusters: array<u32>;
@group(0) @binding(2) var<storage, read> cands: array<u32>;
@group(0) @binding(3) var<storage, read_write> counters: Counters;
@group(0) @binding(4) var<storage, read_write> seen: array<u32>;
@group(0) @binding(5) var<storage, read_write> list: array<vec2u>;
@group(0) @binding(6) var hzb: texture_2d<f32>;

const W = 21u;
fn f(i: u32) -> f32 { return bitcast<f32>(clusters[i]); }

/** 상자(카메라 기준)가 화면에서 차지하는 칸이 모두 그보다 가까운 것으로 덮였으면 true. 조금이라도 애매하면 false(그린다). */
fn covered(lo: vec3f, hi: vec3f) -> bool {
  var mn = vec2f(1e9);
  var mx = vec2f(-1e9);
  var w0 = 1e30;
  for (var k = 0u; k < 8u; k++) {
    let q = frame.viewProj * vec4f(select(lo.x, hi.x, (k & 1u) != 0u), select(lo.y, hi.y, (k & 2u) != 0u), select(lo.z, hi.z, (k & 4u) != 0u), 1.0);
    if (q.w <= frame.params.y) { return false; }
    let n = q.xy / q.w;
    mn = min(mn, n);
    mx = max(mx, n);
    w0 = min(w0, q.w);
  }
  let size = frame.params.zw;
  let p0 = clamp(vec2f(mn.x * 0.5 + 0.5, 0.5 - mx.y * 0.5) * size, vec2f(0.0), size - 1.0);
  let p1 = clamp(vec2f(mx.x * 0.5 + 0.5, 0.5 - mn.y * 0.5) * size, vec2f(0.0), size - 1.0);
  let a = vec2u(p0) >> vec2u(1u);
  let b = vec2u(p1) >> vec2u(1u);
  var level = 0u;
  loop {
    let d = (b >> vec2u(level)) - (a >> vec2u(level));
    if (max(d.x, d.y) < 8u) { break; }
    level++;
    if (level >= frame.clipInfo.z) { return false; }
  }
  // 겹친 면 순위(깊이 ×(1 + 31·2⁻²⁰))보다 넉넉하게 앞으로 잡는다.
  let nearest = frame.params.y / w0 * 1.0001;
  let c0 = a >> vec2u(level);
  let c1 = b >> vec2u(level);
  for (var y = c0.y; y <= c1.y; y++) {
    for (var x = c0.x; x <= c1.x; x++) {
      if (textureLoad(hzb, vec2u(x, y), level).x <= nearest) { return false; }
    }
  }
  return true;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= min(atomicLoad(&counters.cands), arrayLength(&cands))) { return; }
  let s = cands[gid.x];
  let b = s * W;
  let info = clusters[b + 17u];
  var shown = true;
  if (frame.counts.z == 1u) {
    let r = f(b + 3u) * 1.00001 + 0.005;
    let o = vec3f(f(b), f(b + 1u), f(b + 2u)) - frame.camPos.xyz - vec3f(r);
    let q0 = clusters[b + 19u];
    let q1 = clusters[b + 20u];
    let k = 2.0 * r / 255.0;
    let lo = vec3f(vec3u(q0, q0 >> 8u, q0 >> 16u) & vec3u(255u));
    let hi = vec3f(vec3u(q0 >> 24u, q1, q1 >> 8u) & vec3u(255u));
    shown = !covered(o + lo * k, o + hi * k);
  }
  let n = ((info >> 19u) & 0xFFu) * 3u;
  if (shown && seen[s] == 0u) {
    let first = counters.lateFirst + atomicAdd(&counters.lateIdx, n);
    let e = atomicAdd(&counters.late, 1u);
    if (first + n > frame.counts.w || e >= frame.counts.y) { atomicStore(&counters.over, 1u); return; }
    list[frame.counts.y + e] = vec2u(s, first);
  }
  seen[s] = select(0u, 1u, shown);
}
`;

/** 셈틀 → 다음 단계의 간접 명령(칸을 넘은 수는 잘라 낸다). step 0: 쪽 뒤 · 1: 먼저 그릴 것 뒤 · 2: 마저 그릴 것 뒤 */
export const ARGS_WGSL = /* wgsl */`
${FRAME_WGSL}
${COUNTERS_WGSL}
struct Args {
  early: vec3u, a0: u32,        // 0   EARLY 묶음 수
  late: vec3u, a1: u32,         // 16
  expandA: vec3u, a2: u32,      // 32  번호 펼치기(먼저 · 마저 · 투명)
  expandB: vec3u, a3: u32,      // 48
  expandG: vec3u, a4: u32,      // 64
  drawA: array<u32, 5>,         // 80  indexed 간접 그리기
  drawB: array<u32, 5>,         // 100
  drawG: array<u32, 5>,         // 120
};
@group(0) @binding(1) var<storage, read_write> counters: Counters;
@group(0) @binding(2) var<storage, read_write> args: Args;
@group(0) @binding(3) var<storage, read> chunks: array<u32>;
@group(0) @binding(4) var<storage, read> cands: array<u32>;
override STEP: u32 = 0u;

fn groups(n: u32) -> vec3u { return vec3u((min(n, frame.counts.y) + 3u) / 4u, 1u, 1u); }

@compute @workgroup_size(1)
fn main() {
  if (STEP == 0u) {
    args.early = vec3u(min(atomicLoad(&counters.chunks), arrayLength(&chunks)), 1u, 1u);
  } else if (STEP == 1u) {
    args.late = vec3u((min(atomicLoad(&counters.cands), arrayLength(&cands)) + 63u) / 64u, 1u, 1u);
    let n = min(atomicLoad(&counters.earlyIdx), frame.counts.w);
    counters.lateFirst = n;
    args.expandA = groups(atomicLoad(&counters.early));
    args.drawA = array<u32, 5>(n, 1u, 0u, 0u, 0u);
  } else {
    args.expandB = groups(atomicLoad(&counters.late));
    args.expandG = groups(atomicLoad(&counters.glass));
    args.drawB = array<u32, 5>(min(atomicLoad(&counters.lateIdx), frame.counts.w - counters.lateFirst), 1u, counters.lateFirst, 0u, 0u);
    args.drawG = array<u32, 5>(min(atomicLoad(&counters.glassIdx), frame.clipInfo.y), 1u, frame.counts.w, 0u, 0u);
  }
}
`;

/** ④ 그릴 덩어리의 삼각형 번호 펼치기: 번호 = 덩어리 칸 << 7 | 덩어리 안 꼭짓점 → 같은 꼭짓점은 한 번만 계산된다. */
export const EXPAND_WGSL = /* wgsl */`
${COUNTERS_WGSL}
struct Part { first: u32, cap: u32, which: u32, pad: u32 };
@group(0) @binding(0) var<uniform> part: Part;
@group(0) @binding(1) var<storage, read> clusters: array<u32>;
@group(0) @binding(2) var<storage, read> triangles: array<u32>;
@group(0) @binding(3) var<storage, read> list: array<vec2u>;
@group(0) @binding(4) var<storage, read_write> indices: array<u32>;
@group(0) @binding(5) var<storage, read_write> counters: Counters;

@compute @workgroup_size(128)
fn main(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) t: u32) {
  var n = 0u;
  if (part.which == 0u) { n = atomicLoad(&counters.early); } else if (part.which == 1u) { n = atomicLoad(&counters.late); } else { n = atomicLoad(&counters.glass); }
  n = min(n, part.cap);
  for (var c = 0u; c < 4u; c++) {
    let i = wg.x * 4u + c;
    if (i >= n) { return; }
    let e = list[part.first + i];
    let b = e.x * 21u;
    if (t >= ((clusters[b + 17u] >> 19u) & 0xFFu)) { continue; }
    let p = triangles[clusters[b + 16u] + t];
    let at = e.y + t * 3u;
    let id = e.x << 7u;
    indices[at] = id | (p & 127u);
    indices[at + 1u] = id | ((p >> 8u) & 127u);
    indices[at + 2u] = id | ((p >> 16u) & 127u);
  }
}
`;

/** 깊이 피라미드 0단계: 2×2 화소 × 표본 가운데 가장 먼 깊이(reversed-Z 라 가장 작은 값). 화면 밖 칸은 아주 가까운 값(제한하지 않음). */
export const hzbFirstWgsl = (samples: number): string => /* wgsl */`
@group(0) @binding(0) var depth: texture_depth_multisampled_2d;
@group(0) @binding(1) var dst: texture_storage_2d<r32float, write>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let size = textureDimensions(depth);
  var d = 1e9;
  for (var k = 0u; k < 4u; k++) {
    let p = gid.xy * 2u + vec2u(k & 1u, k >> 1u);
    if (p.x >= size.x || p.y >= size.y) { continue; }
    for (var j = 0; j < ${samples}; j++) { d = min(d, textureLoad(depth, p, j)); }
  }
  textureStore(dst, gid.xy, vec4f(d, 0.0, 0.0, 0.0));
}
`;
export const HZB_NEXT_WGSL = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<r32float, write>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let p = gid.xy * 2u;
  let d = min(min(textureLoad(src, p, 0).x, textureLoad(src, p + vec2u(1u, 0u), 0).x), min(textureLoad(src, p + vec2u(0u, 1u), 0).x, textureLoad(src, p + vec2u(1u, 1u), 0).x));
  textureStore(dst, gid.xy, vec4f(d, 0.0, 0.0, 0.0));
}
`;

export const DRAW_WGSL = /* wgsl */`
${FRAME_WGSL}
@group(0) @binding(1) var<storage, read> clusters: array<u32>;
@group(0) @binding(2) var<storage, read> vertices: array<vec2u>;
@group(0) @binding(3) var<storage, read> attrs: array<vec4u>;     // 쪽마다 모은 (타일, 색, 부재 번호, 감싸는 부재)
@group(0) @binding(4) var<storage, read> tiles: array<vec4f>;
@group(0) @binding(5) var<storage, read> objects: array<u32>;
@group(0) @binding(6) var<storage, read> centres: array<vec4f>;   // 부재 상자 중심(분해용, 없으면 길이 1)

const W = 21u;
const SKIN_PUSH = 0.3;
/** 단면이 켜졌을 때만 화소 버림을 넣는다(버림이 있으면 가려진 면을 미리 거르지 못한다). */
override CLIP: bool = false;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) rel: vec3f,
  @location(1) color: vec4f,
  @location(2) @interpolate(flat) id: u32,
};

fn state(id: u32) -> u32 {
  if (id >= arrayLength(&objects)) { return 0u; }
  return objects[id];
}

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VOut {
  var o: VOut;
  let b = (vi >> 7u) * W;
  let v = vertices[clusters[b + 15u] + (vi & 127u)];
  let at = attrs[clusters[b + 18u] + (v.y >> 16u)];
  let id = at.z;
  let st = state(id);
  if ((st & 1u) != 0u) { o.pos = vec4f(2.0, 2.0, 2.0, 1.0); return o; } // 숨김
  let nx = max(f32(i32(v.x << 16u) >> 16u) / 32767.0, -1.0);
  let ny = max(f32(i32(v.x) >> 16u) / 32767.0, -1.0);
  let nz = max(f32(i32(v.y << 16u) >> 16u) / 32767.0, -1.0);
  // 원본 좌표 그대로: 그 꼭짓점이 온 원본 타일의 이동·배율로 되돌린다
  var rel = tiles[at.x * 2u].xyz + tiles[at.x * 2u + 1u].xyz * vec3f(nx, nz, ny);
  if (frame.explode.w != 0.0 && id < arrayLength(&centres)) {
    let c = centres[id];
    if (c.w > 0.0) { rel = rel + (c.xyz - frame.explode.xyz) * frame.explode.w; }
  }
  // 감싸는 부재 안쪽 면: 감싸는 부재가 보이는 동안 시선 방향으로 조금 뒤에(지금 엔진과 같은 규칙).
  if (at.w != 0u && (state(at.w) & 1u) == 0u) {
    let d = max(length(rel), 1e-3);
    rel = rel * (1.0 + SKIN_PUSH / d);
  }
  o.pos = frame.viewProj * vec4f(rel, 1.0);
  // 같은 면에 겹친 부재: 부재 번호로 정한 순위만큼 아주 조금 앞으로(reversed-Z 에서 깊이 ×(1 + 순위·2⁻²⁰)).
  let rank = select(0.0, f32(1u + id % 31u), id > 0u);
  o.pos.z = o.pos.z * (1.0 + rank * 9.5367e-7);
  o.rel = rel;
  o.color = unpack4x8unorm(at.y);
  // 색 구분(파일별·분류별): 상태 단어의 위 24비트 색(기존 화면과 같은 규칙 — 선택·강조가 위)
  if ((st & 8u) != 0u) { o.color = vec4f(f32((st >> 24u) & 255u) / 255.0, f32((st >> 16u) & 255u) / 255.0, f32((st >> 8u) & 255u) / 255.0, o.color.a); }
  if ((st & 2u) != 0u) { o.color = vec4f(0.149, 0.502, 1.0, 1.0); } // 선택(기존 화면과 같은 파랑)
  else if ((st & 4u) != 0u) { o.color = vec4f(1.0, 0.62, 0.078, 1.0); } // 강조(같은 주황)
  o.id = id;
  return o;
}

struct FOut {
  @location(0) color: vec4f,
  @location(1) id: vec4f,
};

@fragment
fn fs(i: VOut) -> FOut {
  if (CLIP && clipped(i.rel)) { discard; }
  var n = normalize(cross(dpdx(i.rel), dpdy(i.rel)));
  if (dot(n, i.rel) > 0.0) { n = -n; }
  let sun = normalize(vec3f(0.3, -0.4, 1.0));
  let fill = normalize(vec3f(-0.5, 0.5, 0.7));
  let light = (1.6 + 1.4 * max(dot(n, sun), 0.0) + 0.6 * max(dot(n, fill), 0.0)) / 3.14159265;
  var o: FOut;
  o.color = vec4f(i.color.rgb * light, i.color.a);
  o.id = vec4f(f32((i.id >> 16u) & 255u) / 255.0, f32((i.id >> 8u) & 255u) / 255.0, f32(i.id & 255u) / 255.0,
    clamp(length(i.rel) / 2000.0, 0.0, 1.0));
  return o;
}
`;

/**
 * 틈 메우기(합성 전 한 번): 줄인 단계의 이웃 덩어리 경계가 1~2화소 어긋나 배경이 비치는 화소를, 양쪽(가로·세로·대각선, 폭 1~2화소)이
 * 같은 부재이고 깊이가 이어질 때만 양쪽 색으로 메운다. 형상은 그대로(그림만) — 다른 부재 사이 틈·깊이가 끊긴 곳(전선 사이 하늘)은 그대로 둔다.
 */
export const FIX_WGSL = /* wgsl */`
@group(0) @binding(0) var picture: texture_2d<f32>;
@group(0) @binding(1) var ids: texture_2d<f32>;
@group(0) @binding(2) var<uniform> flags: vec4u;  // y = 1 이면 틈 메우기

struct VOut { @builtin(position) pos: vec4f };

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VOut {
  var o: VOut;
  let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  return o;
}

struct FOut {
  @location(0) color: vec4f,
  @location(1) id: vec4f,
};

fn idAt(q: vec2i, size: vec2i) -> vec4f { return textureLoad(ids, clamp(q, vec2i(0), size), 0); }
fn colAt(q: vec2i, size: vec2i) -> vec4f { return textureLoad(picture, clamp(q, vec2i(0), size), 0); }

// 두 화소가 이어진 면: 둘 다 형상(배경 아님)이고 깊이 차이가 작다(1 m + 3 %). 부재가 달라도 된다(맞닿은 사면 조각).
fn level(a: vec4f, b: vec4f) -> bool {
  return a.a < 0.999 && b.a < 0.999 && abs(a.a - b.a) < 0.0005 + 0.03 * max(a.a, b.a);
}
// 한쪽이 가는 선이 아니라 면: 바로 옆과 그다음 화소가 모두 형상이고 깊이가 이어진다(부재는 달라도 — 좁은 소단 띠 옆).
// 전선처럼 그 너머가 하늘이면 아니다(전선 사이 하늘은 메우지 않게).
fn wide(a: vec4f, a2: vec4f) -> bool {
  return level(a, a2);
}

@fragment
fn fs(i: VOut) -> FOut {
  let p = vec2i(i.pos.xy);
  let size = vec2i(textureDimensions(ids)) - 1;
  var o: FOut;
  o.color = colAt(p, size);
  o.id = idAt(p, size);
  if ((flags.y & 1u) == 0u) { return o; }
  let here = o.id;
  let dirs = array<vec2i, 4>(vec2i(1, 0), vec2i(0, 1), vec2i(1, 1), vec2i(1, -1));
  let spans = array<vec2i, 3>(vec2i(-1, 1), vec2i(-1, 2), vec2i(-2, 1));
  for (var k = 0; k < 4; k++) {
    for (var s = 0; s < 3; s++) {
      let d = dirs[k];
      let qa = p + d * spans[s].x;
      let qb = p + d * spans[s].y;
      let A = idAt(qa, size);
      let B = idAt(qb, size);
      // 이 화소가 양쪽보다 뒤(배경이 섞임)이고, 양쪽이 이어진 넓은 면일 때만
      if (level(A, B) && here.a > max(A.a, B.a) + 0.002 + 0.02 * max(A.a, B.a)
          && wide(A, idAt(qa - d, size)) && wide(B, idAt(qb + d, size))) {
        let t = f32(-spans[s].x) / f32(spans[s].y - spans[s].x);
        o.color = mix(colAt(qa, size), colAt(qb, size), t);
        o.id = select(B, A, t <= 0.5);
        o.id.a = mix(A.a, B.a, t);
        return o;
      }
    }
  }
  return o;
}
`;

export const COMPOSITE_WGSL = /* wgsl */`
@group(0) @binding(0) var picture: texture_2d<f32>;
@group(0) @binding(1) var ids: texture_2d<f32>;
@group(0) @binding(2) var<uniform> flags: vec4u;  // x = 1 이면 외곽선 끔

struct VOut { @builtin(position) pos: vec4f };

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VOut {
  var o: VOut;
  let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  return o;
}

fn differs(here: vec3f, q: vec2i, size: vec2i) -> f32 {
  let n = textureLoad(ids, clamp(q, vec2i(0), size), 0).rgb;
  return step(0.002, distance(here, n));
}

fn toSrgb(c: vec3f) -> vec3f {
  return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));
}

@fragment
fn fs(i: VOut) -> @location(0) vec4f {
  let p = vec2i(i.pos.xy);
  let size = vec2i(textureDimensions(ids)) - 1;
  let here = textureLoad(ids, p, 0);
  let n = differs(here.rgb, p + vec2i(1, 0), size) + differs(here.rgb, p + vec2i(0, 1), size)
    + differs(here.rgb, p - vec2i(1, 0), size) + differs(here.rgb, p - vec2i(0, 1), size);
  var edge = step(0.5, n) * step(n, 2.5) * select(1.0, 0.0, (flags.x & 1u) != 0u);
  let metres = here.a * 2000.0;
  edge = edge * mix(1.0, 0.25, smoothstep(250.0, 1200.0, metres));
  let c = textureLoad(picture, p, 0).rgb;
  return vec4f(toSrgb(mix(c, c * 0.35, edge * 0.45)), 1.0);
}
`;
