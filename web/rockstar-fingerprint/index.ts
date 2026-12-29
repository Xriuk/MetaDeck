import FingerprintJS from '@fingerprintjs/fingerprintjs';

export interface FingerprintPayload {
  fp: {
    user_agent: string;
    language: string;
    pixel_ratio: number | '';
    timezone_offset: number;
    session_storage: 0 | 1;
    local_storage: 0 | 1;
    indexed_db: 0 | 1;
    open_database: 0 | 1;
    cpu_class: string;
    navigator_platform: string;
    do_not_track: string;
    regular_plugins: string;
    canvas?: string | null;
    webgl?: string | null;
    adblock: string;
    has_lied_os: boolean;
    touch_support: string;
    device_name: string;
    js_fonts: string;
  };
}

interface UserAgentModelData {
  model?: string;
}

interface NavigatorWithLegacy extends Navigator {
  userLanguage?: string;
  browserLanguage?: string;
  systemLanguage?: string;
  cpuClass?: string;
  msMaxTouchPoints?: number;
  userAgentData?: {
    getHighEntropyValues?: (hints: string[]) => Promise<UserAgentModelData>;
  };
}

interface PluginMimeTypeLike {
  type: string;
  suffixes: string;
}

interface PluginLike {
  name: string;
  description: string;
  mimeTypes: PluginMimeTypeLike[];
}

type Pair = [number, number];

function add64(a: Pair, b: Pair): Pair {
  const aParts = [a[0] >>> 16, 65535 & a[0], a[1] >>> 16, 65535 & a[1]];
  const bParts = [b[0] >>> 16, 65535 & b[0], b[1] >>> 16, 65535 & b[1]];
  const res = [0, 0, 0, 0];

  res[3] += aParts[3] + bParts[3];
  res[2] += res[3] >>> 16;
  res[3] &= 65535;
  res[2] += aParts[2] + bParts[2];
  res[1] += res[2] >>> 16;
  res[2] &= 65535;
  res[1] += aParts[1] + bParts[1];
  res[0] += res[1] >>> 16;
  res[1] &= 65535;
  res[0] += aParts[0] + bParts[0];
  res[0] &= 65535;

  return [(res[0] << 16) | res[1], (res[2] << 16) | res[3]];
}

function mul64(a: Pair, b: Pair): Pair {
  const aParts = [a[0] >>> 16, 65535 & a[0], a[1] >>> 16, 65535 & a[1]];
  const bParts = [b[0] >>> 16, 65535 & b[0], b[1] >>> 16, 65535 & b[1]];
  const res = [0, 0, 0, 0];

  res[3] += aParts[3] * bParts[3];
  res[2] += res[3] >>> 16;
  res[3] &= 65535;
  res[2] += aParts[2] * bParts[3];
  res[1] += res[2] >>> 16;
  res[2] &= 65535;
  res[2] += aParts[3] * bParts[2];
  res[1] += res[2] >>> 16;
  res[2] &= 65535;
  res[1] += aParts[1] * bParts[3];
  res[0] += res[1] >>> 16;
  res[1] &= 65535;
  res[1] += aParts[2] * bParts[2];
  res[0] += res[1] >>> 16;
  res[1] &= 65535;
  res[1] += aParts[3] * bParts[1];
  res[0] += res[1] >>> 16;
  res[1] &= 65535;
  res[0] +=
    aParts[0] * bParts[3] +
    aParts[1] * bParts[2] +
    aParts[2] * bParts[1] +
    aParts[3] * bParts[0];
  res[0] &= 65535;

  return [(res[0] << 16) | res[1], (res[2] << 16) | res[3]];
}

function rotl64(v: Pair, shift: number): Pair {
  shift %= 64;
  if (shift === 32) return [v[1], v[0]];
  if (shift < 32) {
    return [
      (v[0] << shift) | (v[1] >>> (32 - shift)),
      (v[1] << shift) | (v[0] >>> (32 - shift)),
    ];
  }
  shift -= 32;
  return [
    (v[1] << shift) | (v[0] >>> (32 - shift)),
    (v[0] << shift) | (v[1] >>> (32 - shift)),
  ];
}

function shl64(v: Pair, shift: number): Pair {
  shift %= 64;
  if (shift === 0) return v;
  if (shift < 32)
    return [(v[0] << shift) | (v[1] >>> (32 - shift)), v[1] << shift];
  return [v[1] << (shift - 32), 0];
}

function xor64(a: Pair, b: Pair): Pair {
  return [a[0] ^ b[0], a[1] ^ b[1]];
}

function fmix64(k: Pair): Pair {
  k = xor64(k, [0, k[0] >>> 1]);
  k = mul64(k, [4283543511, 3981806797]);
  k = xor64(k, [0, k[0] >>> 1]);
  k = mul64(k, [3301882366, 444984403]);
  return xor64(k, [0, k[0] >>> 1]);
}

function murmurX64Hash128(key = '', seed = 0): string {
  const remainder = key.length % 16;
  const bytes = key.length - remainder;
  let h1: Pair = [0, seed];
  let h2: Pair = [0, seed];
  let k1: Pair = [0, 0];
  let k2: Pair = [0, 0];
  const c1: Pair = [2277735313, 289559509];
  const c2: Pair = [1291169091, 658871167];

  let i = 0;
  for (; i < bytes; i += 16) {
    k1 = [
      (255 & key.charCodeAt(i + 4)) |
        ((255 & key.charCodeAt(i + 5)) << 8) |
        ((255 & key.charCodeAt(i + 6)) << 16) |
        ((255 & key.charCodeAt(i + 7)) << 24),
      (255 & key.charCodeAt(i)) |
        ((255 & key.charCodeAt(i + 1)) << 8) |
        ((255 & key.charCodeAt(i + 2)) << 16) |
        ((255 & key.charCodeAt(i + 3)) << 24),
    ];
    k2 = [
      (255 & key.charCodeAt(i + 12)) |
        ((255 & key.charCodeAt(i + 13)) << 8) |
        ((255 & key.charCodeAt(i + 14)) << 16) |
        ((255 & key.charCodeAt(i + 15)) << 24),
      (255 & key.charCodeAt(i + 8)) |
        ((255 & key.charCodeAt(i + 9)) << 8) |
        ((255 & key.charCodeAt(i + 10)) << 16) |
        ((255 & key.charCodeAt(i + 11)) << 24),
    ];

    k1 = rotl64(mul64(k1, c1), 31);
    h1 = rotl64(xor64(h1, mul64(k1, c2)), 27);
    h1 = add64(h1, h2);
    h1 = add64(mul64(h1, [0, 5]), [0, 1390208809]);

    k2 = rotl64(mul64(k2, c2), 33);
    h2 = rotl64(xor64(h2, mul64(k2, c1)), 31);
    h2 = add64(h2, h1);
    h2 = add64(mul64(h2, [0, 5]), [0, 944331445]);
  }

  k1 = [0, 0];
  k2 = [0, 0];

  switch (remainder) {
    case 15:
      k2 = xor64(k2, shl64([0, key.charCodeAt(i + 14)], 48));
    case 14:
      k2 = xor64(k2, shl64([0, key.charCodeAt(i + 13)], 40));
    case 13:
      k2 = xor64(k2, shl64([0, key.charCodeAt(i + 12)], 32));
    case 12:
      k2 = xor64(k2, shl64([0, key.charCodeAt(i + 11)], 24));
    case 11:
      k2 = xor64(k2, shl64([0, key.charCodeAt(i + 10)], 16));
    case 10:
      k2 = xor64(k2, shl64([0, key.charCodeAt(i + 9)], 8));
    case 9:
      k2 = xor64(k2, [0, key.charCodeAt(i + 8)]);
      k2 = mul64(k2, c2);
      k2 = rotl64(k2, 33);
      k2 = mul64(k2, c1);
      h2 = xor64(h2, k2);
    case 8:
      k1 = xor64(k1, shl64([0, key.charCodeAt(i + 7)], 56));
    case 7:
      k1 = xor64(k1, shl64([0, key.charCodeAt(i + 6)], 48));
    case 6:
      k1 = xor64(k1, shl64([0, key.charCodeAt(i + 5)], 40));
    case 5:
      k1 = xor64(k1, shl64([0, key.charCodeAt(i + 4)], 32));
    case 4:
      k1 = xor64(k1, shl64([0, key.charCodeAt(i + 3)], 24));
    case 3:
      k1 = xor64(k1, shl64([0, key.charCodeAt(i + 2)], 16));
    case 2:
      k1 = xor64(k1, shl64([0, key.charCodeAt(i + 1)], 8));
    case 1:
      k1 = xor64(k1, [0, key.charCodeAt(i)]);
      k1 = mul64(k1, c1);
      k1 = rotl64(k1, 31);
      k1 = mul64(k1, c2);
      h1 = xor64(h1, k1);
  }

  h1 = xor64(h1, [0, key.length]);
  h2 = xor64(h2, [0, key.length]);
  h1 = add64(h1, h2);
  h2 = add64(h2, h1);
  h1 = fmix64(h1);
  h2 = fmix64(h2);
  h1 = add64(h1, h2);
  h2 = add64(h2, h1);

  const hex = (n: number) => ('00000000' + (n >>> 0).toString(16)).slice(-8);
  return hex(h1[0]) + hex(h1[1]) + hex(h2[0]) + hex(h2[1]);
}

function hashIfLong(value: unknown): string {
  const str = String(value);
  return str.length > 32 ? murmurX64Hash128(str, 31) : str;
}

function formatPlugins(plugins: PluginLike[] = []): string[] {
  let list = [...plugins];
  if (/palemoon/i.test(navigator.userAgent)) {
    list = list.sort((a, b) =>
      a.name > b.name ? 1 : a.name < b.name ? -1 : 0
    );
  }
  return list.map((plugin) => {
    const mimes = plugin.mimeTypes.map((m) => [m.type, m.suffixes].join('~'));
    return [plugin.name, plugin.description, mimes].join('::');
  });
}

function hasCanvas2D(): boolean {
  const canvas = document.createElement('canvas');
  return Boolean(canvas.getContext && canvas.getContext('2d'));
}

function detectAdblock(): boolean {
  const el = document.createElement('div');
  el.innerHTML = '&nbsp;';
  el.className = 'adsbox';
  try {
    document.body.appendChild(el);
	// @ts-ignore
    const blocked = document.getElementsByClassName('adsbox')[0]?.offsetHeight === 0;
    document.body.removeChild(el);
    return blocked;
  } catch {
    return false;
  }
}

function detectOsName(
  overrideOs?: string,
  uaData?: UserAgentModelData
): string {
  if (overrideOs) return overrideOs;
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('windows phone')) return 'Windows Phone';
  if (ua.includes('steam')) return 'Steam';
  if (ua.includes('xbox series x') || ua.includes('xbox series s'))
    return 'Xbox Series X|S';
  if (ua.includes('xbox one') || ua.includes('xbox_one')) return 'Xbox One';
  if (ua.includes('xbox')) return 'Xbox 360';
  if (uaData?.model && uaData.model.toLowerCase() === 'xbox') return 'Xbox';
  if (ua.includes('playstation 5')) return 'PlayStation 5';
  if (ua.includes('playstation 4')) return 'PlayStation 4';
  if (ua.includes('playstation 3')) return 'PlayStation 3';
  if (ua.includes('win')) return 'Windows';
  if (ua.includes('android')) return 'Android';
  if (ua.includes('linux')) return 'Linux';
  if (ua.includes('nintendo switch')) return 'Nintendo Switch';
  if (ua.includes('iphone') || ua.includes('ipad')) return 'iOS';
  if (ua.includes('mac')) return 'Mac';
  return 'Unknown OS';
}

function detectDeviceName(
  overrideOs?: string,
  uaData?: UserAgentModelData
): string {
  const ua = navigator.userAgent.toLowerCase();
  let browser = 'Unknown browser';
  if (ua.includes('firefox')) browser = 'Firefox';
  else if (ua.includes('ucbrowser')) browser = 'UC Browser';
  else if (ua.includes('maxthon')) browser = 'Maxthon';
  else if (ua.includes('opera') || ua.includes('opr')) browser = 'Opera';
  else if (ua.includes('edge') || ua.includes('edg'))
    browser = 'Microsoft Edge';
  else if (ua.includes('chrome') || ua.includes('crios')) browser = 'Chrome';
  else if (ua.includes('playstation')) browser = 'PlayStation';
  else if (ua.includes('safari')) browser = 'Safari';
  else if (ua.includes('trident')) browser = 'Internet Explorer';
  else if (ua.includes('nintendobrowser')) browser = 'Nintendo';

  const os = detectOsName(overrideOs, uaData);
  return browser === 'PlayStation' || browser === 'Nintendo'
    ? os
    : `${browser} on ${os}`;
}

function hasLiedOs(uaData?: UserAgentModelData): boolean {
  const nav = navigator as NavigatorWithLegacy;
  const os = detectOsName(undefined, uaData);
  const hasTouch =
    'ontouchstart' in window ||
    (nav.maxTouchPoints ?? 0) > 0 ||
    (nav.msMaxTouchPoints ?? 0) > 0;

  if (
    hasTouch &&
    os !== 'Windows Phone' &&
    os !== 'Android' &&
    os !== 'iOS' &&
    os !== 'Other'
  ) {
    return true;
  }

  let oscpu = (nav as { oscpu?: string }).oscpu;
  const platform = (nav.platform || '').toLowerCase();

  if (oscpu !== undefined) {
    oscpu = oscpu.toLowerCase();
    if (oscpu.includes('win') && os !== 'Windows' && os !== 'Windows Phone')
      return true;
    if (oscpu.includes('linux') && os !== 'Linux' && os !== 'Android')
      return true;
    if (oscpu.includes('mac') && os !== 'Mac' && os !== 'iOS') return true;
  }

  return (
    (platform.includes('win') && os !== 'Windows' && os !== 'Windows Phone') ||
    ((platform.includes('linux') ||
      platform.includes('android') ||
      platform.includes('pike')) &&
      os !== 'Linux' &&
      os !== 'Android') ||
    ((platform.includes('mac') ||
      platform.includes('ipad') ||
      platform.includes('ipod') ||
      platform.includes('iphone')) &&
      os !== 'Mac' &&
      os !== 'iOS') ||
    (nav.plugins === undefined && os !== 'Windows' && os !== 'Windows Phone')
  );
}

function detectJsFonts(): string[] {
  const baseFonts = ['monospace', 'sans-serif', 'serif'];
  const fontList = [
    'Andale Mono',
    'Arial',
    'Arial Black',
    'Arial Hebrew',
    'Arial MT',
    'Arial Narrow',
    'Arial Rounded MT Bold',
    'Arial Unicode MS',
    'Bitstream Vera Sans Mono',
    'Book Antiqua',
    'Bookman Old Style',
    'Calibri',
    'Cambria',
    'Cambria Math',
    'Century',
    'Century Gothic',
    'Century Schoolbook',
    'Comic Sans',
    'Comic Sans MS',
    'Consolas',
    'Courier',
    'Courier New',
    'Garamond',
    'Geneva',
    'Georgia',
    'Helvetica',
    'Helvetica Neue',
    'Impact',
    'Lucida Bright',
    'Lucida Calligraphy',
    'Lucida Console',
    'Lucida Fax',
    'LUCIDA GRANDE',
    'Lucida Handwriting',
    'Lucida Sans',
    'Lucida Sans Typewriter',
    'Lucida Sans Unicode',
    'Microsoft Sans Serif',
    'Monaco',
    'Monotype Corsiva',
    'MS Gothic',
    'MS Outlook',
    'MS PGothic',
    'MS Reference Sans Serif',
    'MS Sans Serif',
    'MS Serif',
    'MYRIAD',
    'MYRIAD PRO',
    'Palatino',
    'Palatino Linotype',
    'Segoe Print',
    'Segoe Script',
    'Segoe UI',
    'Segoe UI Light',
    'Segoe UI Semibold',
    'Segoe UI Symbol',
    'Tahoma',
    'Times',
    'Times New Roman',
    'Times New Roman PS',
    'Trebuchet MS',
    'Verdana',
    'Wingdings',
    'Wingdings 2',
    'Wingdings 3',
  ];

  const body = document.getElementsByTagName('body')[0];
  const baseContainer = document.createElement('div');
  const testContainer = document.createElement('div');
  const baseWidth: Record<string, number> = {};
  const baseHeight: Record<string, number> = {};

  const createSpan = () => {
    const span = document.createElement('span');
    span.style.position = 'absolute';
    span.style.left = '-9999px';
    span.style.fontSize = '72px';
    span.innerHTML = 'mmmmmmmmmmlli';
    return span;
  };

  const baseSpans = baseFonts.map((font) => {
    const span = createSpan();
    span.style.fontFamily = font;
    baseContainer.appendChild(span);
    return span;
  });

  body.appendChild(baseContainer);
  for (let i = 0; i < baseFonts.length; i++) {
    baseWidth[baseFonts[i]] = baseSpans[i].offsetWidth;
    baseHeight[baseFonts[i]] = baseSpans[i].offsetHeight;
  }

  const testSpans: Record<string, HTMLSpanElement[]> = {};
  for (const font of fontList) {
    testSpans[font] = baseFonts.map((base) => {
      const span = createSpan();
      span.style.fontFamily = `'${font}',${base}`;
      testContainer.appendChild(span);
      return span;
    });
  }

  body.appendChild(testContainer);
  const detected = fontList.filter((font) =>
    baseFonts.some(
      (base, idx) =>
        testSpans[font][idx].offsetWidth !== baseWidth[base] ||
        testSpans[font][idx].offsetHeight !== baseHeight[base]
    )
  );

  body.removeChild(testContainer);
  body.removeChild(baseContainer);
  return detected;
}

function getCanvasFingerprint(): string {
  const parts: string[] = [];
  const canvas = document.createElement('canvas');
  canvas.width = 2000;
  canvas.height = 200;
  canvas.style.display = 'inline';

  const ctx = canvas.getContext('2d')!;
  ctx.rect(0, 0, 10, 10);
  ctx.rect(2, 2, 6, 6);
  parts.push(
    'canvas winding:' + (!ctx.isPointInPath(5, 5, 'evenodd') ? 'yes' : 'no')
  );

  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#f60';
  ctx.fillRect(125, 1, 62, 20);
  ctx.fillStyle = '#069';
  ctx.font = '11pt no-real-font-123';
  const text = 'Cwm fjordbank glyphs vext quiz, 😃';
  ctx.fillText(text, 2, 15);
  ctx.fillStyle = 'rgba(102, 204, 0, 0.2)';
  ctx.font = '18pt Arial';
  ctx.fillText(text, 4, 45);

  ctx.globalCompositeOperation = 'multiply';
  const circles: Array<[string, number, number]> = [
    ['rgb(255,0,255)', 50, 50],
    ['rgb(0,255,255)', 100, 50],
    ['rgb(255,255,0)', 75, 100],
  ];
  for (const [color, x, y] of circles) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 50, 0, 2 * Math.PI, true);
    ctx.closePath();
    ctx.fill();
  }

  ctx.fillStyle = 'rgb(255,0,255)';
  ctx.arc(75, 75, 75, 0, 2 * Math.PI, true);
  ctx.arc(75, 75, 25, 0, 2 * Math.PI, true);
  ctx.fill('evenodd');

  parts.push('canvas fp:' + canvas.toDataURL());
  return parts.join('~');
}

function hasWebGL(): boolean {
  if (!hasCanvas2D()) return false;
  const canvas = document.createElement('canvas');
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = (canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
  } catch {
    gl = null;
  }
  return Boolean(window.WebGLRenderingContext && gl);
}

function getWebGLFingerprint(): string | null {
  const canvas = document.createElement('canvas');
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = (canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
  } catch {
    gl = null;
  }
  if (!gl) return null;

  const parts: string[] = [];
  const fmt = (arr: Float32Array | Int32Array) => {
    gl!.clearColor(0, 0, 0, 1);
    gl!.enable(gl!.DEPTH_TEST);
    gl!.depthFunc(gl!.LEQUAL);
    gl!.clear(gl!.COLOR_BUFFER_BIT | gl!.DEPTH_BUFFER_BIT);
    return `[${arr[0]}, ${arr[1]}]`;
  };

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-0.2, -0.9, 0, 0.4, -0.26, 0, 0, 0.732134444, 0]),
    gl.STATIC_DRAW
  );

  const prog = gl.createProgram()!;
  const vs = gl.createShader(gl.VERTEX_SHADER)!;
  gl.shaderSource(
    vs,
    'attribute vec2 attrVertex;varying vec2 varyinTexCoordinate;uniform vec2 uniformOffset;void main(){varyinTexCoordinate=attrVertex+uniformOffset;gl_Position=vec4(attrVertex,0,1);}'
  );
  gl.compileShader(vs);

  const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
  gl.shaderSource(
    fs,
    'precision mediump float;varying vec2 varyinTexCoordinate;void main() {gl_FragColor=vec4(varyinTexCoordinate,0,1);}'
  );
  gl.compileShader(fs);

  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.useProgram(prog);

  const attrLoc = gl.getAttribLocation(prog, 'attrVertex');
  const uniformLoc = gl.getUniformLocation(prog, 'uniformOffset');
  gl.enableVertexAttribArray(attrLoc);
  gl.vertexAttribPointer(attrLoc, 3, gl.FLOAT, false, 0, 0);
  gl.uniform2f(uniformLoc, 1, 1);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 3);

  if (gl.canvas) parts.push((gl.canvas as HTMLCanvasElement).toDataURL());
  parts.push('extensions:' + (gl.getSupportedExtensions() || []).join(';'));
  parts.push(
    'webgl aliased line width range:' +
      fmt(gl.getParameter(gl.ALIASED_LINE_WIDTH_RANGE))
  );
  parts.push(
    'webgl aliased point size range:' +
      fmt(gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE))
  );
  parts.push('webgl alpha bits:' + gl.getParameter(gl.ALPHA_BITS));
  parts.push(
    'webgl antialiasing:' +
      (gl.getContextAttributes()?.antialias ? 'yes' : 'no')
  );
  parts.push('webgl blue bits:' + gl.getParameter(gl.BLUE_BITS));
  parts.push('webgl depth bits:' + gl.getParameter(gl.DEPTH_BITS));
  parts.push('webgl green bits:' + gl.getParameter(gl.GREEN_BITS));

  const anisoExt =
    gl.getExtension('EXT_texture_filter_anisotropic') ||
    gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic') ||
    gl.getExtension('MOZ_EXT_texture_filter_anisotropic');
  const maxAniso = anisoExt
    ? (gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number) || 2
    : null;
  parts.push('webgl max anisotropy:' + maxAniso);

  const params: Array<[string, number]> = [
    [
      'webgl max combined texture image units:',
      gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS,
    ],
    ['webgl max cube map texture size:', gl.MAX_CUBE_MAP_TEXTURE_SIZE],
    ['webgl max fragment uniform vectors:', gl.MAX_FRAGMENT_UNIFORM_VECTORS],
    ['webgl max render buffer size:', gl.MAX_RENDERBUFFER_SIZE],
    ['webgl max texture image units:', gl.MAX_TEXTURE_IMAGE_UNITS],
    ['webgl max texture size:', gl.MAX_TEXTURE_SIZE],
    ['webgl max varying vectors:', gl.MAX_VARYING_VECTORS],
    ['webgl max vertex attribs:', gl.MAX_VERTEX_ATTRIBS],
    [
      'webgl max vertex texture image units:',
      gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS,
    ],
    ['webgl max vertex uniform vectors:', gl.MAX_VERTEX_UNIFORM_VECTORS],
    ['webgl red bits:', gl.RED_BITS],
    ['webgl renderer:', gl.RENDERER],
    ['webgl shading language version:', gl.SHADING_LANGUAGE_VERSION],
    ['webgl stencil bits:', gl.STENCIL_BITS],
    ['webgl vendor:', gl.VENDOR],
    ['webgl version:', gl.VERSION],
  ];
  for (const [label, p] of params) {
    parts.push(label + gl.getParameter(p));
  }
  parts.push(
    'webgl max viewport dims:' + fmt(gl.getParameter(gl.MAX_VIEWPORT_DIMS))
  );

  if (gl.getShaderPrecisionFormat) {
    const stages = [
      ['vertex', gl.VERTEX_SHADER],
      ['fragment', gl.FRAGMENT_SHADER],
    ] as const;
    const precisions = [
      ['high float', gl.HIGH_FLOAT],
      ['medium float', gl.MEDIUM_FLOAT],
      ['low float', gl.LOW_FLOAT],
      ['high int', gl.HIGH_INT],
      ['medium int', gl.MEDIUM_INT],
      ['low int', gl.LOW_INT],
    ] as const;

    for (const [stageName, stage] of stages) {
      for (const [precName, prec] of precisions) {
        const info = gl.getShaderPrecisionFormat(stage, prec);
        if (info) {
          parts.push(
            `webgl ${stageName} shader ${precName} precision:${info.precision}`
          );
          parts.push(
            `webgl ${stageName} shader ${precName} precision rangeMin:${info.rangeMin}`
          );
          parts.push(
            `webgl ${stageName} shader ${precName} precision rangeMax:${info.rangeMax}`
          );
        }
      }
    }
  }

  return parts.join('~');
}

let cachedFingerprintPromise: Promise<string> | null = null;

/**
 * Extracts and reproduces the `77033` fingerprint JSON string from the bundle.
 * Pass `forceRefresh = true` to bypass the module-level promise cache.
 */
export async function generateFingerprint(
  options?: {
    overrideOs?: string;
    forceRefresh?: boolean;
  }
): Promise<string> {
  if (cachedFingerprintPromise && !options?.forceRefresh) {
    return cachedFingerprintPromise;
  }

  cachedFingerprintPromise = (async () => {
    const nav = navigator as NavigatorWithLegacy;
    const agentPromise = FingerprintJS.load({ monitoring: false });
    const uaDataPromise = nav.userAgentData?.getHighEntropyValues
      ? nav.userAgentData.getHighEntropyValues(['model'])
      : Promise.resolve<UserAgentModelData>({});

    const [agent, uaData] = await Promise.all([agentPromise, uaDataPromise]);
    const { components: c } = await agent.get();

    const payload: FingerprintPayload = {
      fp: {
        user_agent: hashIfLong(navigator.userAgent),
        language:
          navigator.language ||
          nav.userLanguage ||
          nav.browserLanguage ||
          nav.systemLanguage ||
          '',
        pixel_ratio: window.devicePixelRatio || '',
        timezone_offset: new Date().getTimezoneOffset(),
		// @ts-ignore
        session_storage: c.sessionStorage.value ? 1 : 0,
		// @ts-ignore
        local_storage: c.localStorage.value ? 1 : 0,
		// @ts-ignore
        indexed_db: c.indexedDB.value ? 1 : 0,
		// @ts-ignore
        open_database: c.openDatabase.value ? 1 : 0,
		// @ts-ignore
        cpu_class: c.cpuClass.value || 'unknown',
		// @ts-ignore
        navigator_platform: c.platform.value || 'unknown',
        do_not_track: navigator.doNotTrack || 'unknown',
		// @ts-ignore
        regular_plugins: hashIfLong(formatPlugins(c.plugins.value).join(';')),
        canvas: null,
        webgl: null,
        adblock: hashIfLong(detectAdblock()),
        has_lied_os: hasLiedOs(uaData),
        touch_support: [
		// @ts-ignore
          c.touchSupport.value.maxTouchPoints,
		// @ts-ignore
          c.touchSupport.value.touchEvent,
		// @ts-ignore
          c.touchSupport.value.touchStart,
        ].join(';'),
        device_name: detectDeviceName(options?.overrideOs, uaData),
        js_fonts: hashIfLong(detectJsFonts().join(';')),
      },
    };

    if (hasCanvas2D()) {
      payload.fp.canvas = hashIfLong(getCanvasFingerprint());
    } else {
      delete payload.fp.canvas;
    }

    if (hasWebGL()) {
      const webglFp = getWebGLFingerprint();
      payload.fp.webgl = webglFp ? hashIfLong(webglFp) : null;
    } else {
      delete payload.fp.webgl;
    }

    return JSON.stringify(payload);
  })();

  return cachedFingerprintPromise;
}

async function onload(){
	let fp = await generateFingerprint(FingerprintJS as any);
	let div = document.createElement("div");
	div.textContent = fp;
	document.body.appendChild(div);
}
void onload();