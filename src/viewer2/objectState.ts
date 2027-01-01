import { AlwaysStencilFunc, KeepStencilOp, MeshBasicMaterial, NotEqualStencilFunc, ReplaceStencilOp, DataTexture, FloatType, MeshLambertMaterial, RGBAFormat, ShaderMaterial, UnsignedByteType, NearestFilter, DoubleSide, type Material, type Texture } from 'three';

/**
 * Per-object display state read by the shaders (second viewer, docs/3D뷰_2차_엔진.md). Every vertex carries its
 * object's dbId (_FEATURE_ID_0), so one texel per dbId recolours or hides the object in every level and in tiles
 * that load later — no extra draw pass (the xeokit emphasis pass z-fought) and no per-tile bookkeeping.
 * Texel: rgb = colour, a = 255 colourize (colour mode) · 254 selected · 253 highlighted · 252 ghosted (see-through,
 * not picked) · 1 hidden · 0 as modelled.
 */
const WIDTH = 1024;
export const SELECT_RGB = [38, 128, 255];
export const HIGHLIGHT_RGB = [255, 158, 20];
/** Ghosted objects (간섭 보기 반투명·투명): marked only (a = 252); a second, blended pass draws them (createGhostMaterial). */
const GHOST_RGB = [214, 219, 226];
/**
 * 간섭 보기: 'ghost' 반투명 · 'glass' 투명(더 옅게) — the other objects see-through in a blended pass; 'only' 간섭 객체만 —
 * the other objects hidden.
 */
export type GhostMode = 'ghost' | 'glass' | 'only';
const GHOST_ALPHA: Record<Exclude<GhostMode, 'only'>, number> = { ghost: 0.3, glass: 0.1 };

export class ObjectStateTexture {
  readonly texture: DataTexture;
  private data: Uint8Array<ArrayBuffer>;
  readonly capacity: number;
  /** Colour per object under the states (colour modes): rgba per dbId, a = 255 painted; null = as modelled. */
  private paint: Uint8Array | null = null;
  /** Objects kept solid while every other object is ghosted; null = no ghosting. */
  private ghostKeep: ReadonlySet<number> | null = null;
  private ghostMode: GhostMode = 'ghost';
  /** Opacity of the ghost pass (shared uniform); `on` whether any object is ghosted (the pass is skipped otherwise). */
  readonly ghost = { alpha: { value: GHOST_ALPHA.ghost }, on: false };
  private last: { selected: number[]; highlighted: number[]; hidden: number[] } = { selected: [], highlighted: [], hidden: [] };
  /**
   * 분해(Explode): per object an offset (scene frame, xyz) the shaders add times `factor` — objects move apart from a
   * centre. Shared uniform objects, so every material sees changes at once.
   */
  readonly explode = { offsets: { value: new DataTexture(new Float32Array(4), 1, 1, RGBAFormat, FloatType) as DataTexture }, factor: { value: 0 } };

  constructor(objects: number) {
    const rows = Math.max(1, Math.ceil(Math.max(objects, 1) / WIDTH));
    this.capacity = rows * WIDTH;
    this.data = new Uint8Array(this.capacity * 4);
    this.texture = new DataTexture(this.data, WIDTH, rows, RGBAFormat, UnsignedByteType);
    this.texture.magFilter = this.texture.minFilter = NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
  }

  /** Colour per object (rgba per dbId, a = 255 painted) under selection, highlight and hiding; null = as modelled. */
  setPaint(paint: Uint8Array | null): void {
    this.paint = paint;
    this.apply(this.last.selected, this.last.highlighted, this.last.hidden);
  }

  /** Ghost (or, mode 'only', hide) every object but `keep` (null: none). */
  setGhost(keep: Iterable<number> | null, mode: GhostMode = 'ghost'): void {
    this.ghostKeep = keep ? new Set(keep) : null;
    this.ghostMode = mode;
    if (mode !== 'only') this.ghost.alpha.value = GHOST_ALPHA[mode];
    this.ghost.on = !!this.ghostKeep && mode !== 'only';
    this.apply(this.last.selected, this.last.highlighted, this.last.hidden);
  }

  /** Explode offsets: rgba per dbId (xyz used, scene frame); null clears. */
  setExplodeOffsets(offsets: Float32Array | null): void {
    const old = this.explode.offsets.value;
    if (!offsets) {
      this.explode.offsets.value = new DataTexture(new Float32Array(4), 1, 1, RGBAFormat, FloatType);
    } else {
      const rows = Math.max(1, Math.ceil(offsets.length / 4 / WIDTH));
      const data = new Float32Array(rows * WIDTH * 4);
      data.set(offsets.subarray(0, Math.min(offsets.length, data.length)));
      const tex = new DataTexture(data, WIDTH, rows, RGBAFormat, FloatType);
      tex.magFilter = tex.minFilter = NearestFilter;
      tex.generateMipmaps = false;
      this.explode.offsets.value = tex;
    }
    this.explode.offsets.value.needsUpdate = true;
    old.dispose();
  }

  /** Whether an object is hidden (walk mode passes through it). */
  isHidden(id: number): boolean {
    return id > 0 && id < this.capacity && this.data[id * 4 + 3] === 1;
  }

  /** Hide more objects for one pass (`draw`) and put everything back. */
  without(ids: Iterable<number>, draw: () => void, shown: Iterable<number> = []): void {
    const kept: [number, number][] = [], put = (list: Iterable<number>, a: number) => { for (const id of list) if (id > 0 && id < this.capacity) { kept.push([id, this.data[id * 4 + 3]]); this.data[id * 4 + 3] = a; } };
    put(shown, 0);
    put(ids, 1);
    this.texture.needsUpdate = true;
    // Put back in reverse: an object named twice gets its first (real) value again.
    try { draw(); } finally { for (const [id, a] of kept.reverse()) this.data[id * 4 + 3] = a; this.texture.needsUpdate = true; }
  }

  /** Recompute every texel from the sets (precedence: hidden > selected > highlighted > paint). */
  apply(selected: Iterable<number>, highlighted: Iterable<number>, hidden: Iterable<number>): void {
    this.last = { selected: [...selected], highlighted: [...highlighted], hidden: [...hidden] };
    this.data.fill(0);
    if (this.paint) this.data.set(this.paint.subarray(0, Math.min(this.paint.length, this.data.length)));
    if (this.ghostKeep) {
      const keep = this.ghostKeep, a = this.ghostMode === 'only' ? 1 : 252;
      for (let id = 1; id < this.capacity; id++) {
        if (keep.has(id)) continue;
        const o = id * 4;
        this.data[o] = GHOST_RGB[0]; this.data[o + 1] = GHOST_RGB[1]; this.data[o + 2] = GHOST_RGB[2]; this.data[o + 3] = a;
      }
    }
    const put = (id: number, rgb: number[], a: number) => {
      if (!(id > 0 && id < this.capacity)) return;
      this.data.set([rgb[0], rgb[1], rgb[2], a], id * 4);
    };
    for (const id of this.last.highlighted) put(id, HIGHLIGHT_RGB, 253);
    for (const id of this.last.selected) put(id, SELECT_RGB, 254);
    for (const id of this.last.hidden) put(id, [0, 0, 0], 1);
    this.texture.needsUpdate = true;
  }
}

/**
 * Contained skins (scripts/skins.mjs): a face on the skin of another object that holds it — the tunnels' shotcrete and
 * lining on their excavation, weaving up to SKIN_REACH (0.25 m) in and out of it — carries that object's dbId in
 * `_skin` and is drawn SKIN_PUSH m deeper across the faces (further along a grazing view) while that object is shown,
 * so the outer surface shows instead of contour lines where the two crossed. Selected or highlighted, the face comes
 * that much nearer instead (the selection shows whole); its holder hidden, it stays where it is.
 */
const SKIN_PUSH = 0.3;
const STATE_VERTEX = /* glsl */`
attribute float _feature_id_0;
attribute float _skin;
uniform highp sampler2D objectState;
uniform highp sampler2D explodeOffsets;
uniform float explodeFactor;
/** 분해: the object's offset (scene frame) times the factor, into view space (mvPosition, gl_Position). */
void applyExplode(inout vec4 mv) {
  if (explodeFactor <= 0.0) return;
  int id = int(_feature_id_0 + 0.5);
  ivec2 size = textureSize(explodeOffsets, 0);
  if (id >= size.x * size.y) return;
  vec3 off = texelFetch(explodeOffsets, ivec2(id % size.x, id / size.x), 0).xyz * explodeFactor;
  mv.xyz += (viewMatrix * vec4(off, 0.0)).xyz;
}
varying vec4 vObjectState;
varying float vSkinPush;
vec4 readObjectState() {
  int id = int(_feature_id_0 + 0.5);
  return texelFetch(objectState, ivec2(id % ${WIDTH}, id / ${WIDTH}), 0);
}
float skinPush(vec4 own) {
  int holder = int(_skin + 0.5);
  if (holder <= 0) return 0.0;
  vec4 held = texelFetch(objectState, ivec2(holder % ${WIDTH}, holder / ${WIDTH}), 0);
  if (held.a > 0.0 && held.a < 0.01) return 0.0;
  return abs(own.a - 254.0 / 255.0) < 0.5 / 255.0 || abs(own.a - 253.0 / 255.0) < 0.5 / 255.0 ? -1.0 : 1.0;
}
`;
/**
 * Depth order for faces of different objects in one plane. The model has duplicates (two #인버트 - 27Mpa in tile 949:
 * the same 7,190 triangles) and touching parts drawn as one plane with different triangles (asphalt over a road solid,
 * steel plates on a slab), and with the source's exact coordinates the nearer face changed triangle by triangle or
 * pixel by pixel: mottled patches, outlined. Each object is drawn nearer by its rank (1–31 by id, 32 highlighted, 33
 * selected) × (1.5e-7 in the logarithmic depth + 0.01 of the depth change across a pixel). The constant part separates
 * identical faces (2.5 steps of a 24-bit buffer); the slope part, as a polygon offset does, the interpolation error of
 * differently triangulated ones, which grows at grazing angles. At most 33 × (1.5e-7 + 0.01 px): about 6.5e-5 of the
 * distance and a third of a pixel's depth slope, so only faces closer than that can swap (a selected face 1 cm under a
 * cover seen at 30 m and 25°, both within one pixel). Selected and highlighted objects win over any (a selected piece
 * never shows its twin through it); the terrain (id 0) keeps its depth, so modelled ground wins over the photo.
 * Headless check (SwiftShader, identical and differently triangulated overlaps at 30–1,000 m, MSAA, a gap of 3 cm):
 * one object wins everywhere but a few edge pixels, and the face 3 cm above stays on top. 0.005 per pixel left patches.
 */
const DEPTH_ORDER = /* glsl */`
float mirDepthRank(int id, float state) {
  if (id <= 0) return 0.0;
  if (abs(state - 254.0 / 255.0) < 0.5 / 255.0) return 33.0;
  if (abs(state - 253.0 / 255.0) < 0.5 / 255.0) return 32.0;
  return float(1 + id % 31);
}
`;
/**
 * Ghosted (a = 252): not drawn by the surface pass; the ghost pass (createGhostMaterial) draws them alone, blended over
 * the picture with depth test and no depth write — smooth see-through instead of the earlier 2×2 dot grid, and the
 * kept objects in front of a ghost stay as they are.
 */
const IS_GHOST = 'abs(vObjectState.a - 252.0 / 255.0) < 0.5 / 255.0';
const GHOST_DISCARD = `if (${IS_GHOST}) discard;`;
/** `view`: the fragment's view-space offset to the eye (vViewPosition), for the skin push (no branch: derivatives). */
const APPLY_DEPTH_ORDER = (id: string, view: string) => /* glsl */`
#include <logdepthbuf_fragment>
#if defined( USE_LOGDEPTHBUF )
  {
    float facing = abs(dot(normalize(cross(dFdx(${view}), dFdy(${view}))), normalize(${view})));
    float push = vSkinPush * ${SKIN_PUSH.toFixed(2)} / max(facing, 0.15) * (vFragDepth - 1.0) / max(length(${view}), 1e-3);
    float depth = vIsPerspective == 0.0 ? gl_FragDepth : log2(max(1.0, vFragDepth + push)) * logDepthBufFC * 0.5;
    gl_FragDepth = max(0.0, depth - mirDepthRank(${id}, vObjectState.a) * (1.5e-7 + 0.01 * fwidth(depth)));
  }
#endif
`;
/**
 * 단면 표현 (Navisworks 단면처럼): with a section on (renderer clipping planes), every surface gets a red line where it
 * meets a cutting plane (the fragment's distance to the plane under 1.6 pixels — the section's outline on every cut
 * object, at a constant width whatever the distance; faces parallel to the plane draw none), and the inside of a cut solid — its back faces, seen through the
 * cut — is drawn in the object's own colour without shading, so a cut reads as the object's section instead of dark
 * brown insides.
 */
const SECTION_STYLE = /* glsl */`
#if NUM_CLIPPING_PLANES > 0
  if (!gl_FrontFacing) outgoingLight = diffuseColor.rgb * 0.92;
  float mirCut = 0.0;
  for (int i = 0; i < UNION_CLIPPING_PLANES; i++) {
    vec4 cutPlane = clippingPlanes[i];
    float cutD = cutPlane.w - dot(vClipPosition, cutPlane.xyz);
    // Only faces that cross the plane: a face (nearly) parallel to it — a deck top or a bearing plate at the cut height —
    // has an almost constant distance, and rounding made it flicker between line and no line (red specks).
    // (smoothstep needs edge0 < edge1 — reversed or equal edges are undefined in GLSL and gave noise on some GPUs.)
    float crossing = 1.0 - smoothstep(0.95, 0.985, abs(dot(normal, cutPlane.xyz)));
    mirCut = max(mirCut, crossing * (1.0 - smoothstep(0.0, max(1.6 * fwidth(cutD), 1e-6), cutD)));
  }
  outgoingLight = mix(outgoingLight, vec3(0.86, 0.12, 0.12), mirCut);
#endif
`;
const HIDE = /* glsl */`
  if (vObjectState.a > 0.0 && vObjectState.a < 0.01) gl_Position = vec4(0.0, 0.0, -2.0, 1.0); // hidden: degenerate
`;

/**
 * Second colour output (location 1) for outlines (outline.ts): the object's dbId, 24 bit RGB as in picking (0 = no
 * object: terrain), and in alpha the view distance over OUTLINE_RANGE metres (outlines fade with distance). Ignored
 * when drawing to a target without that attachment (picking, the plain canvas). The distance has its own varying: this
 * code goes before the material's own declarations (vViewPosition is declared after it).
 */
export const OUTLINE_RANGE = 2000;
const ID_VARYINGS = 'flat varying int vOutlineId;\nvarying float vOutlineDepth;\n';
export const ID_OUTPUT = /* glsl */`
layout(location = 1) out highp vec4 mirOutlineId;
${ID_VARYINGS}
void writeOutlineId(int id) {
  mirOutlineId = vec4(float((id >> 16) & 255) / 255.0, float((id >> 8) & 255) / 255.0, float(id & 255) / 255.0,
    clamp(vOutlineDepth / ${OUTLINE_RANGE}.0, 0.0, 1.0));
}
`;
/** Vertex side of ID_OUTPUT: the id (an expression) after begin_vertex, the view distance after project_vertex. */
function withIdVaryings(vertexShader: string, id: string): string {
  return ID_VARYINGS + vertexShader
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n  vOutlineId = ${id};`)
    .replace('#include <project_vertex>', '#include <project_vertex>\n  vOutlineDepth = -mvPosition.z;');
}

/** Terrain (aerial photo) material with the outline id output (0: terrain is one surface). */
export function createTerrainMaterial(photo: Texture | null): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ map: photo, side: DoubleSide });
  material.onBeforeCompile = shader => {
    shader.vertexShader = withIdVaryings(shader.vertexShader, '0');
    shader.fragmentShader = ID_OUTPUT + shader.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n  writeOutlineId(0);');
  };
  material.customProgramCacheKey = () => 'mir-terrain';
  return material;
}

/** Outline id of the walk-mode figure (no object has it): it reads as one shape against everything else. */
export const FIGURE_ID = 0xfffffe;

/** Material of the walk-mode figure (avatar.ts): a lit colour, outlined as one shape. */
export function createFigureMaterial(color: number): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ color });
  material.onBeforeCompile = shader => {
    shader.vertexShader = withIdVaryings(shader.vertexShader, String(FIGURE_ID));
    shader.fragmentShader = ID_OUTPUT + shader.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n  writeOutlineId(vOutlineId);');
  };
  material.customProgramCacheKey = () => 'mir-figure';
  return material;
}

/** Outline id of the machines placed on the model (장비 운용): one shape each, like the figure. */
export const MACHINE_ID = 0xfffffc;

/** Material of placed machines (equipLayer.ts): vertex colours with smooth normals, outlined as one shape. */
export function createMachineMaterial(): MeshLambertMaterial {
  // Stencil 2 where a machine shows: the ground paint, drawn as if nearer than it is, stays off it (surfaces mark 1).
  const material = new MeshLambertMaterial({ vertexColors: true, stencilWrite: true, stencilRef: 2, stencilFunc: AlwaysStencilFunc, stencilZPass: ReplaceStencilOp });
  material.onBeforeCompile = shader => {
    shader.vertexShader = withIdVaryings(shader.vertexShader, String(MACHINE_ID));
    shader.fragmentShader = ID_OUTPUT + shader.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n  writeOutlineId(vOutlineId);');
  };
  material.customProgramCacheKey = () => 'mir-machine';
  return material;
}

/**
 * Paint laid on the ground (장비 운용: 자리 칠하기 · 하중 원): blended, no depth write, depth-tested as if 1.5 m + 2 % of the
 * distance nearer — the ground on screen may be a coarser level than the one its height was read from, and buried it.
 * The outline ids under it stay (alpha 0 in the second output with normal blending), so it draws no lines.
 */
export function createDecalMaterial(opacity: number): MeshBasicMaterial {
  const material = new MeshBasicMaterial({ vertexColors: true, transparent: true, opacity, depthWrite: false, side: DoubleSide, stencilWrite: true, stencilRef: 2, stencilFunc: NotEqualStencilFunc });
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n  float mirFar = length(mvPosition.xyz);\n  mvPosition.xyz *= 1.0 - min(0.3, (1.5 + mirFar * 0.02) / mirFar);\n  gl_Position = projectionMatrix * mvPosition;');
    shader.fragmentShader = 'layout(location = 1) out highp vec4 mirOutlineId;\n' + shader.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n  mirOutlineId = vec4(0.0);');
  };
  material.customProgramCacheKey = () => 'mir-decal';
  return material;
}

/**
 * Shared surface material: vertex colours, flat shading (the tiles carry no normals), Lambert lighting (cheap on
 * mobile), object-state recolour/hide. One instance for opaque and one for transparent content.
 */
export function createSurfaceMaterial(state: ObjectStateTexture, transparent: boolean): MeshLambertMaterial {
  return buildSurface(state, transparent, false);
}

/**
 * The ghost pass (간섭 보기 반투명·투명): only ghosted objects, in their own colour lightened, at the shared opacity, over
 * the picture (depth test, no depth write). The id output is written with alpha 0, so with normal blending the outline
 * ids under it stay as they were (a ghost draws no outlines).
 */
export function createGhostMaterial(state: ObjectStateTexture): MeshLambertMaterial {
  return buildSurface(state, true, true);
}

function buildSurface(state: ObjectStateTexture, transparent: boolean, ghostPass: boolean): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ vertexColors: true, flatShading: true, side: DoubleSide, transparent, depthWrite: !transparent });
  // Stencil: what the surface pass draws marks 1 (ghosted objects are discarded there, so with a ghost view on that is the
  // kept A·B); the ghost pass draws only where 0, so a see-through object in front never dims the clash pair.
  material.stencilWrite = true;
  material.stencilRef = 1;
  material.stencilFunc = ghostPass ? NotEqualStencilFunc : AlwaysStencilFunc;
  material.stencilZPass = ghostPass ? KeepStencilOp : ReplaceStencilOp;
  material.onBeforeCompile = shader => {
    shader.uniforms.objectState = { value: state.texture };
    shader.vertexShader = STATE_VERTEX + shader.vertexShader
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vObjectState = readObjectState();\n  vSkinPush = skinPush(vObjectState);')
      .replace('#include <project_vertex>', `#include <project_vertex>\n  applyExplode(mvPosition); gl_Position = projectionMatrix * mvPosition;\n${HIDE}`);
    shader.uniforms.explodeOffsets = state.explode.offsets;
    shader.uniforms.explodeFactor = state.explode.factor;
    shader.uniforms.ghostAlpha = state.ghost.alpha;
    shader.vertexShader = withIdVaryings(shader.vertexShader, 'int(_feature_id_0 + 0.5)');
    const colour = ghostPass
      ? `  if (!(${IS_GHOST})) discard;\n  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.88, 0.91), 0.45);\n  diffuseColor.a = ghostAlpha;`
      : `  diffuseColor.rgb = mix(diffuseColor.rgb, vObjectState.rgb, step(0.5, vObjectState.a));\n  ${GHOST_DISCARD}`;
    shader.fragmentShader = 'varying vec4 vObjectState;\nvarying float vSkinPush;\nuniform float ghostAlpha;\n' + ID_OUTPUT + DEPTH_ORDER + shader.fragmentShader
      .replace('#include <logdepthbuf_fragment>', APPLY_DEPTH_ORDER('vOutlineId', 'vViewPosition'))
      .replace('#include <color_fragment>', `#include <color_fragment>\n${colour}\n`)
      .replace('#include <opaque_fragment>', `${ghostPass ? '' : SECTION_STYLE}\n#include <opaque_fragment>`)
      .replace('#include <dithering_fragment>', `#include <dithering_fragment>\n  ${ghostPass ? 'mirOutlineId = vec4(0.0);' : 'writeOutlineId(vOutlineId);'}`);
  };
  material.customProgramCacheKey = () => `mir-surface-${transparent}${ghostPass ? '-ghost' : ''}`;
  return material;
}

/**
 * Picking: pass 0 writes the dbId (24 bit RGB, 0 = none), pass 1 the view depth / far packed in RGBA.
 * Hidden objects are skipped like in the surface material.
 */
export function createPickMaterial(state: ObjectStateTexture): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { objectState: { value: state.texture }, mode: { value: 0 }, far: { value: 1e6 }, explodeOffsets: state.explode.offsets, explodeFactor: state.explode.factor },
    side: DoubleSide,
    clipping: true, // 단면: what is cut away is not picked

    // The logarithmic depth chunks (no-ops without a log depth buffer) keep the nearest surface the one drawn on screen.
    vertexShader: STATE_VERTEX + /* glsl */`
      #include <common>
      #include <logdepthbuf_pars_vertex>
      #include <clipping_planes_pars_vertex>
      varying float vDepth;
      varying vec3 vView;
      flat varying int vId;
      void main() {
        vObjectState = readObjectState();
        vSkinPush = skinPush(vObjectState);
        vId = int(_feature_id_0 + 0.5);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        applyExplode(mv);
        vDepth = -mv.z;
        vView = -mv.xyz;
        gl_Position = projectionMatrix * mv;
        #include <logdepthbuf_vertex>
        vec4 mvPosition = mv;
        #include <clipping_planes_vertex>
        ${HIDE}
      }`,
    // The same depth order as the surfaces, so a click picks the face that is drawn.
    fragmentShader: /* glsl */`
      #include <packing>
      #include <logdepthbuf_pars_fragment>
      #include <clipping_planes_pars_fragment>
      uniform int mode;
      uniform float far;
      varying float vDepth;
      varying vec3 vView;
      varying vec4 vObjectState;
      varying float vSkinPush;
      flat varying int vId;
      ${DEPTH_ORDER}
      void main() {
        #include <clipping_planes_fragment>
        if (abs(vObjectState.a - 252.0 / 255.0) < 0.5 / 255.0) discard; // ghosted: clicks go through
        ${APPLY_DEPTH_ORDER('vId', 'vView')}
        if (mode == 0) gl_FragColor = vec4(float((vId >> 16) & 255) / 255.0, float((vId >> 8) & 255) / 255.0, float(vId & 255) / 255.0, 1.0);
        else gl_FragColor = packDepthToRGBA(clamp(vDepth / far, 0.0, 0.999999));
      }`,
  });
}

export type SurfaceMaterials = { opaque: Material; transparent: Material };
