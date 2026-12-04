#version 300 es
// Composição final: bloom, exposição, vinheta, mapeamento tonal e dithering.
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uBloomStr;   // fração de energia espalhada pelo bloom
uniform float uBloomNorm;  // 1 / número de níveis somados
uniform float uExposure;   // EV
uniform float uVignette;
uniform float uSaturation;
uniform int   uTonemap;    // 0 AgX, 1 ACES, 2 Reinhard, 3 linear (clip)
uniform int   uDiag;       // 1 = modo diagnóstico: mostra as cores sem processamento
uniform int   uHasBloom;
uniform float uFrame;
uniform vec2  uSrcSize;    // resolução da imagem traçada
uniform int   uBicubic;    // 1 = ampliar com Catmull-Rom (imagem traçada menor que a tela)

// Catmull-Rom com 9 leituras bilineares (M. Pettineo): amplia quadros de resolução reduzida
// com muito mais nitidez que o bilinear. Pode ter leve "ringing": cortamos negativos.
vec3 sampleCatmullRom(sampler2D tex, vec2 uv, vec2 size) {
  vec2 sp = uv * size;
  vec2 t1 = floor(sp - 0.5) + 0.5;
  vec2 f = sp - t1;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 t0 = (t1 - 1.0) / size, t3 = (t1 + 2.0) / size, t12 = (t1 + w2 / w12) / size;
  vec3 r = texture(tex, vec2(t0.x, t0.y)).rgb * w0.x * w0.y
         + texture(tex, vec2(t12.x, t0.y)).rgb * w12.x * w0.y
         + texture(tex, vec2(t3.x, t0.y)).rgb * w3.x * w0.y
         + texture(tex, vec2(t0.x, t12.y)).rgb * w0.x * w12.y
         + texture(tex, vec2(t12.x, t12.y)).rgb * w12.x * w12.y
         + texture(tex, vec2(t3.x, t12.y)).rgb * w3.x * w12.y
         + texture(tex, vec2(t0.x, t3.y)).rgb * w0.x * w3.y
         + texture(tex, vec2(t12.x, t3.y)).rgb * w12.x * w3.y
         + texture(tex, vec2(t3.x, t3.y)).rgb * w3.x * w3.y;
  return max(r, 0.0);
}

// --- AgX (Troy Sobotka), aproximação polinomial de Benjamin Wrensch ---
vec3 agxContrast(vec3 x) {
  vec3 x2 = x * x, x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
const mat3 AGX_IN = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051,
                         0.0784335999999992, 0.878468636469772, 0.0784336,
                         0.0792237451477643, 0.0791661274605434, 0.879142973793104);
vec3 agx(vec3 c) {
  c = AGX_IN * c;
  c = clamp(log2(max(c, 1e-10)), -12.47393, 4.026069);
  c = (c + 12.47393) / 16.499999;
  c = agxContrast(c);
  return inverse(AGX_IN) * c; // já codificado para exibição (≈ gama sRGB)
}

// --- ACES (ajuste de Stephen Hill) ---
const mat3 ACES_IN = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
const mat3 ACES_OUT = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
vec3 aces(vec3 v) {
  v = ACES_IN * v;
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return ACES_OUT * (a / b);
}

vec3 srgbEncode(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

void main() {
  vec3 c = uBicubic == 1 ? sampleCatmullRom(uScene, vUv, uSrcSize) : texture(uScene, vUv).rgb;
  if (uDiag == 1) {
    o = vec4(pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
    return;
  }
  if (uHasBloom == 1) c = mix(c, texture(uBloom, vUv).rgb * uBloomNorm, uBloomStr);
  c *= exp2(uExposure);
  vec2 q = vUv - 0.5;
  c *= max(1.0 - uVignette * dot(q, q) * 1.8, 0.0);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3(l), c, uSaturation), 0.0);

  vec3 d;
  if (uTonemap == 0) d = agx(c);
  else if (uTonemap == 1) d = srgbEncode(aces(c));
  else if (uTonemap == 2) d = srgbEncode(c / (1.0 + l));
  else d = srgbEncode(c);

  // Dithering triangular de ±1 LSB: elimina faixas nos degradês escuros
  float n = hash(gl_FragCoord.xy + fract(uFrame * 0.618) * 117.0) + hash(gl_FragCoord.yx + 31.7) - 1.0;
  d += n / 255.0;
  o = vec4(clamp(d, 0.0, 1.0), 1.0);
}
