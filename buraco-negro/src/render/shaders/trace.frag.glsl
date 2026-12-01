#version 300 es
// =============================================================================
// Traçador de raios em Kerr — geodésicas nulas exatas, integradas para trás no tempo.
// Mesma formulação de src/physics/kerr.js (testada em tests/physics.test.mjs):
// Hamiltoniano em Boyer–Lindquist, tempo de Mino, u = cos θ, RK4 com passo adaptativo.
// =============================================================================
precision highp float;
precision highp int;
precision highp sampler2D;

out vec4 fragColor;

// ---- câmera ----
uniform vec2  uRes;        // resolução do alvo de traçado
uniform vec2  uJitter;     // deslocamento subpixel (anti-aliasing progressivo)
uniform float uTanHalf;    // tan(FOV/2) na menor dimensão da tela
uniform vec2  uCenter;     // centro óptico (fração da tela): desloca a imagem p/ a área visível
uniform vec3  uCamF;       // frente  } base da câmera no referencial ZAMO local,
uniform vec3  uCamR;       // direita } componentes (r̂, θ̂, φ̂)
uniform vec3  uCamU;       // cima    }
uniform vec3  uCamPos;     // (r, θ, φ) da câmera
uniform vec2  uCamTrig;    // (cos θ, sin θ) da câmera, calculados em precisão dupla no JS
uniform vec4  uZamo;       // α, ω, ϖ, ρ na posição da câmera
uniform float uSqrtDelta;  // √Δ na câmera
uniform vec3  uCamVel;     // velocidade da câmera relativa ao ZAMO (r̂, θ̂, φ̂)
uniform float uPixAng;     // ângulo de um pixel (rad)

// ---- buraco negro e integração ----
uniform float uSpin;       // a/M com sinal (a < 0: disco retrógrado)
uniform float uRh;         // horizonte externo r₊
uniform float uRcap;       // raio de captura numérica (dentro da região de fótons)
uniform float uREsc;       // raio de escape
uniform float uEps;        // tolerância do passo (variação máx. de ln r / ângulo por passo)
uniform int   uMaxSteps;

// ---- disco ----
uniform float uRisco;
uniform vec2  uIscoEL;     // E e L específicos no ISCO (gás em queda)
uniform float uRout;
uniform int   uProfile;    // 0 = Novikov–Thorne, 1 = lei de potência T ∝ r^(-3/4)
uniform vec4  uNT0;        // x₀, C₁, C₂, C₃  (fluxo de Page–Thorne)
uniform vec4  uNT1;        // x₁, x₂, x₃, f_pico
uniform float uTPeak;      // temperatura de pico (K)
uniform float uLogYNorm;   // log2 da luminância de um corpo negro a uTPeak (normalização)
uniform float uTurb;       // intensidade da turbulência
uniform float uOpacity;
uniform int   uOctaves;
uniform float uTime;       // tempo coordenado (em M) — anima o disco
uniform float uFlowPeriod; // período do mapa de fluxo (rotação diferencial sem enrolar)

// ---- céu, flags e visualização ----
uniform int   uSky;        // 0 nenhum, 1 estrelas + Via Láctea, 2 grade
uniform float uSkyBright;
uniform int   uFlags;      // 1 disco, 2 Doppler, 4 redshift gravitacional, 8 gás em queda, 16 céu relativístico
uniform int   uView;       // 0 realista, 1 fator g, 2 ordem da imagem, 3 custo (passos)

uniform sampler2D uBB;     // tabela de corpo negro (CIE 1931): rgb com Y=1, a = log2(Y/Y6500)
uniform vec3  uBBInfo;     // log10 Tmin, log10 Tmax, N

const float PI = 3.14159265358979;
const float TAU = 6.28318530717959;

// Constantes do raio atual (globais para evitar passar parâmetros a cada derivada)
float gA, gA2, gB, gKu;

// -----------------------------------------------------------------------------
// Equações de movimento no tempo de Mino.  y = (r, u, p_r, w),  q = (φ_suave, t, φ_polar)
// φ = φ_suave + φ_polar; o termo b/sin²θ (φ_polar) é tratado analiticamente perto do eixo.
// -----------------------------------------------------------------------------
const float POLAR_CAP = 0.03;

void derivs(vec4 y, out vec4 dy, out vec3 dq) {
  float r = y.x, u = y.y;
  float s2 = max(1.0 - u * u, 1e-7);
  float D = r * r - 2.0 * r + gA2;
  float P = r * r + gA2 - gA * gB;
  float PD = P / D;
  dy = vec4(D * y.z,
            y.w,
            -(r - 1.0) * (y.z * y.z + PD * PD) + 2.0 * r * PD,
            -gKu * u - 2.0 * gA2 * u * u * u);
  dq = vec3(-gA + gA * PD,
            gA * (gB - gA * s2) + (r * r + gA2) * PD,
            gB / s2);
}

void rk4(inout vec4 y, inout vec3 q, float h, vec4 k1, vec3 l1) {
  vec4 k2, k3, k4; vec3 l2, l3, l4;
  derivs(y + 0.5 * h * k1, k2, l2);
  derivs(y + 0.5 * h * k2, k3, l3);
  derivs(y + h * k3, k4, l4);
  y += (h / 6.0) * (k1 + 2.0 * k2 + 2.0 * k3 + k4);
  q += (h / 6.0) * (l1 + 2.0 * l2 + 2.0 * l3 + l4);
}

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

// Resultado do sombreamento do disco (para os modos de diagnóstico)
float gFirst = -1.0;
float orderFirst = -1.0;

void shadeDisk(float r, float ph, float t, float pr, float w, float Ecam, float EF, float order,
               inout vec3 acc, inout float trans) {
  float a = gA, a2 = gA2, r2 = r * r;
  float D = r2 - 2.0 * r + a2;
  bool plunge = r < uRisco;
  if (plunge && (uFlags & 8) == 0) return;

  // --- energia do fóton medida pelo gás: E_em = −p·u (p_t = −1, p_φ = b) ---
  float Eem, Om;
  if (!plunge) {
    float sr = sqrt(r), r15 = r * sr;
    Om = 1.0 / (r15 + a);
    float ut = (r15 + a) / sqrt(r15 * (r15 - 3.0 * sr + 2.0 * a));
    Eem = ut * (1.0 - Om * gB);
  } else {
    float E = uIscoEL.x, L = uIscoEL.y;
    float ut = ((r2 + a2 + 2.0 * a2 / r) * E - (2.0 * a / r) * L) / D;
    float uph = ((1.0 - 2.0 / r) * L + (2.0 * a / r) * E) / D;
    float X = E * (r2 + a2) - a * L;
    float R = X * X - D * (r2 + (L - a * E) * (L - a * E));
    float ur = -sqrt(max(R, 0.0)) / r2;
    Eem = ut - pr * ur - gB * uph;
    Om = uph / ut;
  }
  // ZAMO no ponto de emissão (equador) — separa o redshift gravitacional do Doppler
  float A = (r2 + a2) * (r2 + a2) - a2 * D;
  float alphaE = r * sqrt(max(D, 1e-9) / A);
  float EzE = (1.0 - (2.0 * a * r / A) * gB) / alphaE;
  float gFull = Ecam / Eem;
  float gGrav = EF / EzE;
  float g = ((uFlags & 2) != 0 ? gFull / gGrav : 1.0) * ((uFlags & 4) != 0 ? gGrav : 1.0);

  // --- temperatura e densidade ---
  float T = plunge ? diskTemperature(uRisco * 1.03) * sqrt(r / uRisco) : diskTemperature(r);
  // borda externa difusa: a densidade (e a opacidade) cai ao longo dos 45% externos do disco
  float dens = smoothstep(uRout, uRout * 0.55, r);
  if (plunge) dens *= 0.7 * pow(smoothstep(uRh, uRisco, r), 1.5);
  else if (uProfile == 1) dens *= smoothstep(uRisco * 0.995, uRisco * 1.04, r);

  float tex = diskTexture(r, ph, uTime + t, Om);
  float clump = mix(1.0, 0.12 + 1.75 * tex * tex, uTurb);

  // Profundidade óptica ao longo da linha de visada inclinada: τ ∝ 1/|cos i|
  float cosi = abs(w) / (r * EzE);
  float tau = uOpacity * 7.0 * dens * mix(1.0, 0.25 + 1.5 * tex, uTurb) / max(cosi, 0.06);
  float alpha = 1.0 - exp(-tau);

  vec3 I;
  if (uProfile == 0) {
    I = bbRadiance(g * T);                       // físico: espectro de corpo negro a g·T
  } else {
    // artístico: cromaticidade de corpo negro, brilho com queda suave (∝ r^-1,5) e
    // beaming bolométrico g⁴ quando o Doppler está ligado
    float rr = plunge ? 1.0 : r / uRisco;
    I = bbLookup(g * T).rgb * pow(rr, -1.5) * g * g * g * g * 1.4;
  }
  I *= clump;
  if (alpha > 0.02 && gFirst < 0.0) { gFirst = g; orderFirst = order; }
  acc += trans * alpha * I;
  trans *= 1.0 - alpha;
}

// -----------------------------------------------------------------------------
// Céu
// -----------------------------------------------------------------------------
// Estrelas num cube map: cada face é uma grade N×N com no máximo uma estrela por célula.
// Busca 3×3 vizinhos (a PSF nunca é cortada) e compensa o ângulo sólido de cada célula
// pelo Jacobiano (1 + u² + v²)^(−3/2), para a densidade ficar uniforme no céu.
// (Uma rede 3D "fatiada" pela esfera criava manchas sem/cheias de estrelas perto dos eixos.)
vec3 cubeFaceDir(float face, vec2 uv) {
  if (face < 0.5) return vec3(1.0, uv.x, uv.y);
  if (face < 1.5) return vec3(-1.0, uv.x, uv.y);
  if (face < 2.5) return vec3(uv.y, 1.0, uv.x);
  if (face < 3.5) return vec3(uv.y, -1.0, uv.x);
  if (face < 4.5) return vec3(uv.x, uv.y, 1.0);
  return vec3(uv.x, uv.y, -1.0);
}

vec3 starLayer(vec3 dir, float N, float prob, float gs, float seed, float bright) {
  vec3 ad = abs(dir);
  vec2 uv; float face;
  if (ad.x >= ad.y && ad.x >= ad.z) { uv = dir.yz / ad.x; face = dir.x > 0.0 ? 0.0 : 1.0; }
  else if (ad.y >= ad.z) { uv = dir.zx / ad.y; face = dir.y > 0.0 ? 2.0 : 3.0; }
  else { uv = dir.xy / ad.z; face = dir.z > 0.0 ? 4.0 : 5.0; }
  vec2 cell = floor((uv * 0.5 + 0.5) * N);
  float sig = clamp(uPixAng * 0.7, 1e-4, 0.6 / N);   // largura angular da PSF (≈ 0,7 pixel)
  float norm = (4.9e-7) / (sig * sig);               // fluxo total independe da resolução
  vec3 col = vec3(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 c = cell + vec2(float(i), float(j));
      if (c.x < 0.0 || c.y < 0.0 || c.x >= N || c.y >= N) continue;
      vec3 h = hash33(vec3(c, face * 131.0 + seed));
      vec2 suv = (c + 0.2 + 0.6 * h.xy) / N * 2.0 - 1.0;
      if (h.z > prob * pow(1.0 + dot(suv, suv), -1.5)) continue;
      vec3 dl = dir - normalize(cubeFaceDir(face, suv));
      float psf = exp(-0.5 * dot(dl, dl) / (sig * sig));
      if (psf < 1e-4) continue;
      vec3 h2 = hash33(vec3(c.yx + 0.5, face * 17.0 + seed * 3.1));
      float amp = bright * (0.03 + 0.6 * pow(h2.x, 8.0) + 8.0 * pow(h2.x, 60.0)); // muitas fracas, poucas brilhantes
      float Tst = 2800.0 + 27000.0 * pow(h2.y, 3.5);                             // maioria fria (K/M)
      col += bbLookup(Tst * gs).rgb * (amp * psf * norm);
    }
  }
  return col;
}

vec3 milkyWay(vec3 dir) {
  vec3 GC = normalize(vec3(-0.93, 0.28, 0.22));               // centro galáctico
  vec3 N0 = vec3(0.25, 0.35, 1.0);
  vec3 N = normalize(N0 - dot(N0, GC) * GC);                  // normal do plano galáctico
  float lat = dot(dir, N);
  float band = exp(-lat * lat / (2.0 * 0.075 * 0.075)) + 0.35 * exp(-lat * lat / (2.0 * 0.2 * 0.2));
  float bulge = exp(-(1.0 - dot(dir, GC)) / 0.05);
  float clouds = fbm3(dir * 5.0, 5);
  float detail = fbm3(dir * 19.0 + 4.0, 4);
  float dust = smoothstep(0.42, 0.72, fbm3(dir * 8.0 + 11.0, 5)) * exp(-lat * lat / (2.0 * 0.05 * 0.05));
  float I = band * (0.15 + clouds * (0.55 + 0.5 * detail)) * (1.0 + 4.0 * bulge) * (1.0 - 0.9 * dust);
  vec3 col = mix(vec3(0.55, 0.66, 1.0), vec3(1.0, 0.8, 0.55), clamp(0.25 + bulge * 1.2, 0.0, 1.0));
  float neb = pow(fbm3(dir * 10.0 + 23.0, 4), 5.0) * band * 6.0;
  col = col * I + vec3(1.0, 0.25, 0.4) * neb * 0.25;
  return col * 0.05;
}

vec3 skyStars(vec3 dir, float gs) {
  vec3 c = vec3(0.0006, 0.0007, 0.001);                          // fundo difuso
  c += milkyWay(dir) * pow(gs, 4.0);
  c += starLayer(dir, 42.0, 0.35, gs, 1.0, 1.6);
  c += starLayer(dir, 105.0, 0.45, gs, 7.0, 0.7);
  c += starLayer(dir, 220.0, 0.55, gs, 13.0, 0.35);
  return c * uSkyBright;
}

vec3 skyGrid(vec3 dir, vec3 ddx, vec3 ddy) {
  float th = acos(clamp(dir.z, -1.0, 1.0));
  float ph = atan(dir.y, dir.x);
  float k = 12.0 / PI;                                          // linhas a cada 15°
  vec2 g = vec2(ph, th) * k;
  // derivadas sem a costura de atan em ±π
  float rxy = max(dot(dir.xy, dir.xy), 1e-8);
  float dphx = (dir.x * ddx.y - dir.y * ddx.x) / rxy, dphy = (dir.x * ddy.y - dir.y * ddy.x) / rxy;
  float sth = max(sqrt(rxy), 1e-4);
  float dthx = -ddx.z / sth, dthy = -ddy.z / sth;
  vec2 fw = vec2(abs(dphx) + abs(dphy), abs(dthx) + abs(dthy)) * k + 1e-5;
  vec2 gd = abs(fract(g - 0.5) - 0.5) / fw;
  float line = 1.0 - smoothstep(0.6, 1.6, min(gd.x, gd.y));
  line *= 1.0 - smoothstep(0.25, 0.9, max(fw.x, fw.y));       // some onde a lente comprime demais
  float checker = mod(floor(g.x) + floor(g.y), 2.0);
  vec3 base = dir.z > 0.0 ? mix(vec3(0.03, 0.09, 0.26), vec3(0.06, 0.16, 0.40), checker)
                          : mix(vec3(0.28, 0.10, 0.03), vec3(0.42, 0.19, 0.05), checker);
  if (abs(ph) < 0.13 && abs(th - PI * 0.5) < 0.13) base = vec3(0.9, 0.85, 0.2); // marcador em φ=0
  return mix(base, vec3(0.95), line * 0.8) * uSkyBright * 0.5;
}

// -----------------------------------------------------------------------------
// Paletas dos modos de diagnóstico
// -----------------------------------------------------------------------------
vec3 turbo(float x) {
  x = clamp(x, 0.0, 1.0);
  vec4 kr = vec4(0.13572138, 4.61539260, -42.66032258, 132.13108234);
  vec4 kg = vec4(0.09140261, 2.19418839, 4.84296658, -14.18503333);
  vec4 kb = vec4(0.10667330, 12.64194608, -60.58204836, 110.36276771);
  vec2 kr2 = vec2(-152.94239396, 59.28637943);
  vec2 kg2 = vec2(4.27729857, 2.82956604);
  vec2 kb2 = vec2(-89.90310912, 27.34824973);
  vec4 v4 = vec4(1.0, x, x * x, x * x * x);
  vec2 v2 = v4.zw * v4.z;
  return vec3(dot(v4, kr) + dot(v2, kr2), dot(v4, kg) + dot(v2, kg2), dot(v4, kb) + dot(v2, kb2));
}
vec3 diverging(float x) { // x ∈ [−1, 1]: azul (blueshift) ← branco → vermelho (redshift)
  vec3 blue = vec3(0.12, 0.35, 0.95), red = vec3(0.9, 0.15, 0.1), mid = vec3(0.95);
  return x > 0.0 ? mix(mid, blue, clamp(x, 0.0, 1.0)) : mix(mid, red, clamp(-x, 0.0, 1.0));
}

#ifdef DIRECT
vec3 directTonemap(vec3 c) {
  c = c * (2.51 * c + 0.03) / (c * (2.43 * c + 0.59) + 0.14);
  return pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
}
#endif

// -----------------------------------------------------------------------------
void main() {
  // Direção de visão do pixel no referencial da câmera
  vec2 p = (gl_FragCoord.xy + uJitter - uCenter * uRes) / (0.5 * min(uRes.x, uRes.y));
  vec3 d = normalize(uCamF + uTanHalf * (p.x * uCamR + p.y * uCamU));
  vec3 nc = -d; // propagação física do fóton (chega à câmera)

  // Aberração: câmera → ZAMO (boost de Lorentz); D = E_ZAMO / E_câmera
  vec3 n = nc;
  float Dcam = 1.0;
  float v2 = dot(uCamVel, uCamVel);
  if (v2 > 1e-10) {
    float vv = sqrt(v2);
    vec3 vh = uCamVel / vv;
    float gam = inversesqrt(1.0 - v2);
    float nv = dot(nc, vh);
    Dcam = gam * (1.0 + vv * nv);
    n = (nc + ((gam - 1.0) * nv + gam * vv) * vh) / Dcam;
  }

  // Constantes de movimento (E∞ = 1): b = p_φ e Carter Q
  float alpha = uZamo.x, omega = uZamo.y, varpi = uZamo.z, rho = uZamo.w;
  float EF = 1.0 / (alpha + omega * varpi * n.z);   // energia medida pelo ZAMO
  float Ecam = EF / Dcam;                           // energia medida pela câmera
  float pr = EF * rho * n.x / uSqrtDelta;
  float pth = EF * rho * n.y;
  gA = uSpin; gA2 = gA * gA;
  gB = EF * varpi * n.z;
  // cos θ₀ e sin θ₀ vêm do JS: sin/cos de GPU podem ter erro ~1e-4 e, se sin² + cos² ≠ 1,
  // o oscilador em u nasce com "energia" errada (o raio não chega tão perto do polo quanto
  // deveria e o giro em φ fica incompleto — aparecia como uma costura no eixo da imagem).
  float ct0 = uCamTrig.x, st0 = uCamTrig.y;
  float Q = pth * pth + ct0 * ct0 * (gB * gB / (st0 * st0) - gA2);
  gKu = Q + gB * gB - gA2;
  float omegaU = sqrt(max(Q + gB * gB + gA2, 1e-6));
  // w₀ tirado do próprio vínculo (du/dσ)² = U(u): resíduo zero por construção
  float c2 = ct0 * ct0;
  float U0 = Q - gKu * c2 - gA2 * c2 * c2;
  float w0 = -sign(st0 * pth) * sqrt(max(U0, 0.0));

  vec4 y = vec4(uCamPos.x, ct0, pr, w0);
  vec3 q = vec3(uCamPos.z, 0.0, 0.0);
  float dPolar = abs(gB) / omegaU;           // distância angular mínima ao eixo
  float polarSign = gB >= 0.0 ? -1.0 : 1.0;  // sinal de b·h (h < 0)

  vec3 acc = vec3(0.0);
  float trans = 1.0;
  int status = 0;            // 0 não terminou, 1 capturado, 2 escapou, 3 disco opaco
  int steps = 0;
  float crossings = 0.0;
  bool diskOn = (uFlags & 1) != 0;

  for (int i = 0; i < 4096; i++) {
    if (i >= uMaxSteps) break;
    vec4 k; vec3 l;
    derivs(y, k, l);
    float s2 = max(1.0 - y.y * y.y, 0.0);
    float rate = length(vec3(k.x / y.x, omegaU / max(sqrt(s2), 0.25), gB / max(s2, POLAR_CAP * POLAR_CAP)));
    float h = uEps / max(rate, 1e-6);
    h = -min(h, 0.5 * (y.x - uRh) / max(abs(k.x), 1e-9));
    vec4 yp = y; vec3 qp = q;
    rk4(y, q, h, k, l);
    steps++;

    // Capuz polar: giro de φ analítico (χ(s) = arccos(d/s) a partir da maior aproximação)
    float sa = sqrt(max(1.0 - yp.y * yp.y, 0.0)), sb = sqrt(max(1.0 - y.y * y.y, 0.0));
    if (min(sa, sb) < POLAR_CAP) {
      float ca = acos(min(dPolar / max(sa, 1e-20), 1.0)), cb = acos(min(dPolar / max(sb, 1e-20), 1.0));
      q.z = qp.z + polarSign * (yp.w * y.w < 0.0 ? ca + cb : abs(ca - cb));
    }

    if (yp.y * y.y < 0.0) {           // cruzou o plano equatorial
      if (diskOn) {
        vec4 yh = yp; vec3 qh = qp;
        rk4(yh, qh, h * yp.y / (yp.y - y.y), k, l);
        if (abs(yh.w) > 1e-7) {
          float dl = -yh.y / yh.w;      // Newton em u = 0
          if (abs(dl) < abs(h)) { vec4 kh; vec3 lh; derivs(yh, kh, lh); rk4(yh, qh, dl, kh, lh); }
        }
        if (yh.x < uRout && yh.x > uRh) {
          shadeDisk(yh.x, qh.x + qh.z, qh.y, yh.z, yh.w, Ecam, EF, crossings, acc, trans);
          if (trans < 0.004) { status = 3; break; }
        }
      }
      crossings += 1.0;
    }
    if (y.x < uRcap) { status = 1; break; }
    if (y.x > uREsc) { status = 2; break; }
  }

  // Direção no céu (avaliada para todos os pixels: derivadas exigem fluxo uniforme)
  vec4 kf; vec3 lf;
  derivs(y, kf, lf);
  float uu = y.y, ss = sqrt(max(1.0 - uu * uu, 1e-12));
  float phiF = q.x + q.z, dphiF = lf.x + lf.z;
  float cp = cos(phiF), sp = sin(phiF);
  float dsd = -uu * kf.y / ss;
  vec3 skyDir = -normalize(vec3(kf.x * ss * cp + y.x * dsd * cp - y.x * ss * sp * dphiF,
                                kf.x * ss * sp + y.x * dsd * sp + y.x * ss * cp * dphiF,
                                kf.x * uu + y.x * kf.y));
  vec3 ddx = dFdx(skyDir), ddy = dFdy(skyDir);
#ifdef DEBUG_OUTPUT
  // Usado pelo teste GPU × CPU (tests/gpu-vs-cpu.test.mjs): direção no céu + estado do raio
  fragColor = vec4(skyDir, float(status) + float(steps) / 100000.0);
  return;
#endif

  // Deslocamento espectral da luz das estrelas (fonte no infinito, E∞ = 1)
  float gs = 1.0;
  if ((uFlags & 16) != 0) gs = ((uFlags & 4) != 0 ? EF : 1.0) * ((uFlags & 2) != 0 ? 1.0 / Dcam : 1.0);
  vec3 sky = vec3(0.0);
  if (uSky == 1) sky = skyStars(skyDir, gs);
  else if (uSky == 2) sky = skyGrid(skyDir, ddx, ddy);

  vec3 col = acc + (status == 2 ? trans * sky : vec3(0.0));

  if (uView == 1) {
    // Mapa do fator de redshift g (escala log₂ de −1,5 a +1,5)
    col = status == 2 ? sky * 0.15 : vec3(0.02);
    if (gFirst > 0.0) col = diverging(log2(gFirst) / 1.5);
    col = pow(col, vec3(2.2));
  } else if (uView == 2) {
    // Ordem da imagem: 0 = direta, 1 = primeira imagem lenteada, 2+ = anel de fótons
    col = status == 2 ? sky * 0.1 : vec3(0.0);
    if (orderFirst >= 0.0) {
      vec3 pal[4] = vec3[4](vec3(1.0, 0.55, 0.15), vec3(0.2, 0.75, 1.0), vec3(0.95, 0.25, 0.85), vec3(0.4, 1.0, 0.35));
      col = pal[int(min(orderFirst, 3.0))];
    }
    col = pow(col, vec3(2.2));
  } else if (uView == 3) {
    col = pow(turbo(float(steps) / float(uMaxSteps)), vec3(2.2));
  } else if (uView == 4) {
    // Direção de origem da luz no céu (RGB = xyz): revela a estrutura da lente
    col = status == 2 ? pow(skyDir * 0.5 + 0.5, vec3(2.2)) : vec3(0.0);
    if (status == 3) col = vec3(0.02);
  }

  col = clamp(col, 0.0, 30000.0);
  if (!(col.r >= 0.0 && col.g >= 0.0 && col.b >= 0.0)) col = vec3(0.0); // descarta NaN
#ifdef DIRECT
  if (uView == 0) col = directTonemap(col);
  else col = pow(col, vec3(1.0 / 2.2));
#endif
  fragColor = vec4(col, 1.0);
}
