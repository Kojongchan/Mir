/**
 * 신엔진 시험(D41) — WGSL 셰이더. 덩어리 기록 18단어(scripts/lab/pack.mjs, 엔진이 올릴 때 15~17·14 를 고쳐 씀):
 *   0-3 화면 밖 제외 구 · 4-8 자기 단계 구+오차 · 9-13 부모 단계 구+오차 · 14 더 고운 단계 페이지(전역, 없음 0xFFFFFFFF)
 *   15 꼭짓점 시작(풀 전체 번호) · 16 삼각형 시작 · 17 타일(11비트) | 꼭짓점 수<<11 | 삼각형 수<<19 | 투명<<27 (빈 칸 0xFFFFFFFF)
 * 좌표: 타일셋(Z 위). 그릴 때는 카메라 기준(카메라 위치를 뺀 값)이라 수 km 떨어져도 떨리지 않는다.
 * 깊이: reversed-Z(가까울수록 1) + float32 — 셰이더가 깊이를 직접 쓰지 않아 「가려진 면 안 칠하기」가 그대로 동작한다.
 */

export const FRAME_WGSL = /* wgsl */`
struct Frame {
  viewProj: mat4x4f,
  camPos: vec4f,      // 절대 위치(타일셋, m) · w = 화소/m 환산(높이/2 ÷ tan(시야/2))
  params: vec4f,      // x = 허용 화면 오차(px) · y = 가까운 면(m) · z, w = 화면 크기(px)
  planes: array<vec4f, 5>,
  counts: vec4u,      // x = 덩어리 칸 수 · y = 보이는 목록 한쪽 크기 · z = 점검 스위치(1 화면 밖 제외 끔, 2 단계 고르기 끔) · w = 1 이면 꼭짓점마다 타일(v2)
  clip: array<vec4f, 6>, // 단면 평면(카메라 기준): dot(xyz, rel) + w >= 0 인 쪽만 남는다
  clipInfo: vec4u,    // x = 단면 평면 수 · y = 1 이면 외곽선 끔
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

export const CULL_WGSL = /* wgsl */`
${FRAME_WGSL}
@group(0) @binding(1) var<storage, read> clusters: array<u32>;
@group(0) @binding(2) var<storage, read> resident: array<u32>;
@group(0) @binding(3) var<storage, read_write> visible: array<u32>;
@group(0) @binding(4) var<storage, read_write> args: array<atomic<u32>>;

const W = 18u;
fn f(i: u32) -> f32 { return bitcast<f32>(clusters[i]); }
fn projErr(c: vec3f, r: f32, e: f32) -> f32 {
  let d = max(length(c - frame.camPos.xyz) - r, frame.params.y);
  return e * frame.camPos.w / d;
}

@compute @workgroup_size(64)
fn cull(@builtin(global_invocation_id) gid: vec3u) {
  let s = gid.x;
  if (s >= frame.counts.x) { return; }
  let b = s * W;
  let info = clusters[b + 17u];
  if (info == 0xFFFFFFFFu) { return; }
  let dbg = frame.counts.z;
  if ((dbg & 2u) == 0u) {
  // 단계 고르기: 부모 단계가 이 거리에서 너무 거칠고(> 기준), 자기보다 고운 단계가 없거나 필요 없을 때만 그린다.
  if (projErr(vec3f(f(b + 9u), f(b + 10u), f(b + 11u)), f(b + 12u), f(b + 13u)) <= frame.params.x) { return; }
  let rp = clusters[b + 14u];
  if (rp != 0xFFFFFFFFu) {
    let fine = projErr(vec3f(f(b + 4u), f(b + 5u), f(b + 6u)), f(b + 7u), f(b + 8u)) > frame.params.x;
    if (fine && ((resident[rp >> 5u] >> (rp & 31u)) & 1u) == 1u) { return; }
  }
  }
  // 빈 덩어리(지워진 묶음 자리 표시 — 페이지 요청용)는 그릴 것이 없다.
  if (((info >> 19u) & 0xFFu) == 0u) { return; }
  if ((dbg & 8u) != 0u && clusters[b + 14u] == 0xFFFFFFFFu) { return; }   // 점검: 원본 단계 빼기
  if ((dbg & 16u) != 0u && clusters[b + 14u] != 0xFFFFFFFFu) { return; }  // 점검: 원본 단계만
  // 화면 밖이면 뺀다(덩어리 하나 단위).
  let c = vec3f(f(b), f(b + 1u), f(b + 2u)) - frame.camPos.xyz;
  let r = f(b + 3u);
  if ((dbg & 1u) == 0u) {
    for (var i = 0u; i < 5u; i++) {
      let p = frame.planes[i];
      if (dot(p.xyz, c) + p.w < -r) { return; }
    }
  }
  // 단면에 통째로 잘려 나간 덩어리도 뺀다.
  for (var i = 0u; i < frame.clipInfo.x; i++) {
    let p = frame.clip[i];
    if (dot(p.xyz, c) + p.w < -r) { return; }
  }
  var t = (info >> 27u) & 1u;
  if ((dbg & 4u) != 0u) { t = 0u; }
  let k = atomicAdd(&args[1u + t * 4u], 1u);
  visible[t * frame.counts.y + k] = s;
  atomicAdd(&args[8u + t], (info >> 19u) & 0xFFu);
}
`;

export const DRAW_WGSL = /* wgsl */`
${FRAME_WGSL}
@group(0) @binding(1) var<storage, read> clusters: array<u32>;
@group(0) @binding(2) var<storage, read> vertices: array<u32>;
@group(0) @binding(3) var<storage, read> triangles: array<u32>;
@group(0) @binding(4) var<storage, read> tiles: array<vec4f>;
@group(0) @binding(5) var<storage, read> visible: array<u32>;
@group(0) @binding(6) var<storage, read> objects: array<u32>;
@group(0) @binding(7) var<storage, read> centres: array<vec4f>;   // 부재 상자 중심(분해용, 없으면 길이 1)

const W = 18u;
const SKIN_PUSH = 0.3;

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
fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  var o: VOut;
  let b = visible[ii] * W;
  let info = clusters[b + 17u];
  let tri = vi / 3u;
  if (tri >= ((info >> 19u) & 0xFFu)) {
    o.pos = vec4f(2.0, 2.0, 2.0, 1.0); // 빈 자리: 화면 밖으로
    return o;
  }
  let packed = triangles[clusters[b + 16u] + tri];
  let lv = (packed >> (8u * (vi % 3u))) & 0xFFu;
  let v = (clusters[b + 15u] + lv) * 5u;
  let w0 = vertices[v];
  let w1 = vertices[v + 1u];
  let nx = max(f32(i32(w0 << 16u) >> 16u) / 32767.0, -1.0);
  let ny = max(f32(i32(w0) >> 16u) / 32767.0, -1.0);
  let nz = max(f32(i32(w1 << 16u) >> 16u) / 32767.0, -1.0);
  // v1: 덩어리의 타일 · v2(공간 블록): 꼭짓점마다 원본 타일(위치 넷째 칸) — 원본 좌표 그대로
  let tile = select(info & 0x7FFu, w1 >> 16u, frame.counts.w == 1u);
  let a = tiles[tile * 2u];
  let s = tiles[tile * 2u + 1u];
  var rel = a.xyz + s.xyz * vec3f(nx, nz, ny);
  let id = vertices[v + 3u];
  let st = state(id);
  if ((st & 1u) != 0u) { o.pos = vec4f(2.0, 2.0, 2.0, 1.0); return o; } // 숨김
  if (frame.explode.w != 0.0 && id < arrayLength(&centres)) {
    let c = centres[id];
    if (c.w > 0.0) { rel = rel + (c.xyz - frame.explode.xyz) * frame.explode.w; }
  }
  // 감싸는 부재 안쪽 면: 감싸는 부재가 보이는 동안 시선 방향으로 조금 뒤에(지금 엔진과 같은 규칙).
  let holder = vertices[v + 4u];
  if (holder != 0u && (state(holder) & 1u) == 0u) {
    let d = max(length(rel), 1e-3);
    rel = rel * (1.0 + SKIN_PUSH / d);
  }
  o.pos = frame.viewProj * vec4f(rel, 1.0);
  // 같은 면에 겹친 부재: 부재 번호로 정한 순위만큼 아주 조금 앞으로(reversed-Z 에서 깊이 ×(1 + 순위·2⁻²⁰)).
  let rank = select(0.0, f32(1u + id % 31u), id > 0u);
  o.pos.z = o.pos.z * (1.0 + rank * 9.5367e-7);
  o.rel = rel;
  o.color = unpack4x8unorm(vertices[v + 2u]);
  // 색 구분(파일별·분류별): 상태 단어의 위 24비트 색(기존 화면과 같은 규칙 — 선택·강조가 위)
  if ((st & 8u) != 0u) { o.color = vec4f(f32((st >> 24u) & 255u) / 255.0, f32((st >> 16u) & 255u) / 255.0, f32((st >> 8u) & 255u) / 255.0, o.color.a); }
  if ((st & 2u) != 0u) { o.color = vec4f(0.149, 0.502, 1.0, 1.0); } // 선택(기존 화면과 같은 파랑)
  else if ((st & 4u) != 0u) { o.color = vec4f(1.0, 0.62, 0.078, 1.0); } // 강조(같은 주황)
  if ((frame.counts.z & 4u) != 0u) { // 점검: 단계별 색(원본 빨강 → 굵을수록 파랑), 투명 표시는 노랑
    let lvl = select(clamp(log2(max(bitcast<f32>(clusters[b + 8u]), 0.01) / 0.01) / 12.0, 0.0, 1.0), 0.0, clusters[b + 14u] == 0xFFFFFFFFu);
    o.color = vec4f(1.0 - lvl, 0.2, lvl, 1.0);
    if (((info >> 27u) & 1u) == 1u) { o.color = vec4f(1.0, 1.0, 0.0, 1.0); }
  }
  o.id = id;
  return o;
}

struct FOut {
  @location(0) color: vec4f,
  @location(1) id: vec4f,
};

@fragment
fn fs(i: VOut) -> FOut {
  if (clipped(i.rel)) { discard; }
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
