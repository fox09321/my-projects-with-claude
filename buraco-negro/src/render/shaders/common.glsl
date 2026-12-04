// =============================================================================
// common.glsl — código compartilhado pelo traçador (trace.frag) e pelo re-sombreamento
// a partir do cache de geodésicas (shade.frag): ruído, corpo negro e emissão do disco.
// Incluído pelo build/renderer no lugar da linha "//@include common".
// =============================================================================
const float PI = 3.14159265358979;
const float TAU = 6.28318530717959;

uniform float uSpin;       // a/M com sinal (a < 0: disco retrógrado)
uniform float uRh;         // horizonte externo r₊
uniform int   uFlags;      // 1 disco, 2 Doppler, 4 redshift gravitacional, 8 gás em queda, 16 céu relativístico
uniform sampler2D uBB;     // tabela de corpo negro (CIE 1931): rgb com Y=1, a = log2(Y/Y6500)
uniform vec3  uBBInfo;     // log10 Tmin, log10 Tmax, N
// ---- disco ----
uniform float uRisco;
uniform vec2  uIscoEL;     // E e L específicos no ISCO (gás em queda)
uniform float uRout;
uniform int   uProfile;    // 0 = Novikov–Thorne, 1 = artístico
uniform vec4  uNT0;        // x₀, C₁, C₂, C₃  (fluxo de Page–Thorne)
uniform vec4  uNT1;        // x₁, x₂, x₃, f_pico
uniform float uTPeak;      // temperatura de pico (K)
uniform float uLogYNorm;   // log2 da luminância de um corpo negro a uTPeak (normalização)
uniform float uTurb;       // intensidade da turbulência
uniform float uOpacity;
uniform int   uOctaves;
uniform float uTime;       // tempo coordenado (em M) — anima o disco
uniform float uFlowPeriod; // período do mapa de fluxo (rotação diferencial sem enrolar)

uniform vec4  uSpot;       // ponto quente: (ligado, raio r_s, Ω_s, fase inicial)

float gA, gA2;             // spin e spin² (globais, atribuídos no main)

// -----------------------------------------------------------------------------
// Ruído (hash sem seno, Dave Hoskins) e fBm
// -----------------------------------------------------------------------------
float hash11(float p) { p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hash13(vec3 p3) { p3 = fract(p3 * .1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
vec3 hash33(vec3 p3) {
  p3 = fract(p3 * vec3(.1031, .1030, .0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}

// Ruído de valor 2D periódico em y (período inteiro) — sem costura em φ = ±π
float vnoiseP(vec2 x, float period) {
  vec2 i = floor(x), f = fract(x);
  vec2 w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float y0 = mod(i.y, period), y1 = mod(i.y + 1.0, period);
  float a = hash12(vec2(i.x, y0)), b = hash12(vec2(i.x + 1.0, y0));
  float c = hash12(vec2(i.x, y1)), d = hash12(vec2(i.x + 1.0, y1));
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}
float fbmP(vec2 x, float period) {
  float v = 0.0, amp = 0.5, norm = 0.0;
  for (int i = 0; i < 7; i++) {
    if (i >= uOctaves) break;
    v += amp * vnoiseP(x, period);
    norm += amp;
    x = x * 2.0 + vec2(19.17, 0.0);  // y dobra exatamente → periodicidade preservada
    period *= 2.0;
    amp *= 0.5;
  }
  return v / norm;
}

float vnoise3(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  vec3 w = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), w.x),
                 mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), w.x), w.y),
             mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), w.x),
                 mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), w.x), w.y), w.z);
}
float fbm3(vec3 x, int oct) {
  float v = 0.0, amp = 0.5;
  for (int i = 0; i < 6; i++) {
    if (i >= oct) break;
    v += amp * vnoise3(x);
    x = x * 2.03 + vec3(7.1, 3.3, 1.7);
    amp *= 0.5;
  }
  return v / (1.0 - 2.0 * amp); // soma das amplitudes usadas = 1 − 0,5ⁿ = 1 − 2·amp
}

// -----------------------------------------------------------------------------
// Corpo negro: consulta à tabela CIE (interpolação linear em log T)
// -----------------------------------------------------------------------------
vec4 bbLookup(float T) {
  float lt = log(max(T, 1.0)) * 0.43429448190;
  float N1 = uBBInfo.z - 1.0;
  float x = (lt - uBBInfo.x) / (uBBInfo.y - uBBInfo.x) * N1;
  if (x <= 0.0) return vec4(texelFetch(uBB, ivec2(0, 0), 0).rgb, -200.0);
  if (x >= N1) {
    vec4 c = texelFetch(uBB, ivec2(int(N1), 0), 0);
    c.a += log2(T) - uBBInfo.y * 3.32192809489; // Rayleigh–Jeans: Y ∝ T
    return c;
  }
  int i = int(x);
  return mix(texelFetch(uBB, ivec2(i, 0), 0), texelFetch(uBB, ivec2(i + 1, 0), 0), x - float(i));
}
// Radiância de um corpo negro a T, normalizada para ~1 em T = uTPeak
vec3 bbRadiance(float T) {
  vec4 c = bbLookup(T);
  return c.rgb * exp2(min(c.a - uLogYNorm, 14.0));
}

// -----------------------------------------------------------------------------
// Disco de acreção
// -----------------------------------------------------------------------------

// Fluxo de Novikov–Thorne normalizado pelo pico (forma fechada de Page & Thorne)
float ntFlux(float r) {
  float x = sqrt(r), x0 = uNT0.x;
  float B = x - x0 - 1.5 * gA * log(x / x0);
  B -= uNT0.y * log(max((x - uNT1.x) / (x0 - uNT1.x), 1e-30));
  if (uNT0.z != 0.0) B -= uNT0.z * log(max((x - uNT1.y) / (x0 - uNT1.y), 1e-30));
  B -= uNT0.w * log(max((x - uNT1.z) / (x0 - uNT1.z), 1e-30));
  return max(B, 0.0) / (x * x * x * x * (x * x * x - 3.0 * x + 2.0 * gA)) / uNT1.w;
}

// Novikov–Thorne: T ∝ F^{1/4}.  Artístico: cor mais quente por fora, T ∝ r^{-1/2}.
float diskTemperature(float r) {
  if (uProfile == 0) return uTPeak * pow(ntFlux(r), 0.25);
  return uTPeak * pow(r / uRisco, -0.5);
}

// Padrão turbulento em coordenadas do gás (ln r, φ comóvel): filamentos alongados em φ
float diskPattern(float lr, float ph, float seed) {
  float v = ph / TAU;
  float sh = hash11(seed) * 61.0;
  float big = fbmP(vec2(lr * 2.6 + sh, v * 4.0), 4.0);
  float fine = fbmP(vec2(lr * 15.0 + sh * 1.7, v * 7.0), 7.0);
  return mix(big, fine, 0.62);
}

// Mapa de fluxo com duas fases defasadas: o padrão gira com Ω(r) (rotação diferencial)
// mas é renovado periodicamente, evitando que se enrole indefinidamente.
float diskTexture(float r, float ph, float t, float Om) {
  float lr = log(r);
  float c = t / uFlowPeriod;
  float p0 = fract(c), p1 = fract(c + 0.5);
  float w0 = 1.0 - abs(2.0 * p0 - 1.0), w1 = 1.0 - w0;
  float n0 = diskPattern(lr, ph - Om * p0 * uFlowPeriod, floor(c));
  float n1 = diskPattern(lr, ph - Om * p1 * uFlowPeriod, floor(c + 0.5) + 0.5);
  float n = w0 * n0 + w1 * n1;
  n = 0.5 + (n - 0.5) / sqrt(w0 * w0 + w1 * w1); // preserva o contraste durante a mistura
  return clamp(n, 0.0, 1.0);
}


// Velocidade angular do gás: kepleriana fora do ISCO; geodésica de mergulho dentro dele
float diskOmega(float r) {
  if (r >= uRisco) return 1.0 / (r * sqrt(r) + gA);
  float a = gA, a2 = gA2, r2 = r * r, D = r2 - 2.0 * r + a2;
  float E = uIscoEL.x, L = uIscoEL.y;
  float ut = ((r2 + a2 + 2.0 * a2 / r) * E - (2.0 * a / r) * L) / D;
  float uph = ((1.0 - 2.0 / r) * L + (2.0 * a / r) * E) / D;
  return uph / ut;
}

// Emissão de um cruzamento do disco dada a geometria (independente do tempo):
// r, φ, atraso t da luz, fator g e cos i (inclinação local da linha de visada).
// Devolve a radiância I e a opacidade alpha da camada.
void diskEmission(float r, float ph, float t, float g, float cosi, out vec3 I, out float alpha) {
  I = vec3(0.0);
  alpha = 0.0;
  bool plunge = r < uRisco;
  if (plunge && (uFlags & 8) == 0) return;
  float T = plunge ? diskTemperature(uRisco * 1.03) * sqrt(r / uRisco) : diskTemperature(r);
  // borda externa difusa: a densidade (e a opacidade) cai ao longo dos 45% externos do disco
  float dens = smoothstep(uRout, uRout * 0.55, r);
  if (plunge) dens *= 0.7 * pow(smoothstep(uRh, uRisco, r), 1.5);
  else if (uProfile == 1) dens *= smoothstep(uRisco * 0.995, uRisco * 1.04, r);

  float tex = diskTexture(r, ph, uTime + t, diskOmega(r));
  float clump = mix(1.0, 0.12 + 1.75 * tex * tex, uTurb);

  // Ponto quente em órbita kepleriana (flare): posição na fase do INSTANTE DE EMISSÃO
  // (uTime + t, com t < 0 = atraso da luz), por isso a imagem primária e a secundária
  // mostram fases diferentes da órbita.
  float spot = 0.0;
  if (uSpot.x > 0.5) {
    float dph = ph - (uSpot.w + uSpot.z * (uTime + t));
    dph -= TAU * floor(dph / TAU + 0.5);                 // menor arco em (−π, π]
    float dr = r - uSpot.y, ds = uSpot.y * dph;
    float sig = 0.12 * uSpot.y + 0.3;                    // tamanho ~ 12% do raio da órbita
    spot = exp(-0.5 * (dr * dr + ds * ds) / (sig * sig));
    T *= 1.0 + 0.9 * spot;                               // mais quente → mais azul e brilhante
    dens = max(dens, spot);
    clump = mix(clump, 1.0, spot);
  }
  // Profundidade óptica ao longo da linha de visada inclinada: τ ∝ 1/|cos i|
  float tau = uOpacity * 7.0 * dens * mix(1.0, 0.25 + 1.5 * tex, uTurb) / max(cosi, 0.06);
  alpha = 1.0 - exp(-tau);
  if (uProfile == 0) {
    I = bbRadiance(g * T);                       // físico: espectro de corpo negro a g·T
  } else {
    // artístico: cromaticidade de corpo negro, brilho com queda suave (∝ r^-1,5) e
    // beaming bolométrico g⁴ quando o Doppler está ligado
    float rr = plunge ? 1.0 : r / uRisco;
    I = bbLookup(g * T).rgb * pow(rr, -1.5) * g * g * g * g * 1.4;
  }
  I *= clump;
}
