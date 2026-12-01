#version 300 es
// Redução 13 amostras (Jimenez, "Next Generation Post Processing in Call of Duty: AW", 2014).
// No primeiro nível aplica a média de Karis (pesos 1/(1+luma)) para suprimir "vaga-lumes".
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uSrc;
uniform vec2 uTexel;   // 1 / tamanho da textura de origem
uniform int uKaris;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 karis(vec3 a, vec3 b, vec3 c, vec3 d) {
  float wa = 1.0 / (1.0 + luma(a)), wb = 1.0 / (1.0 + luma(b)), wc = 1.0 / (1.0 + luma(c)), wd = 1.0 / (1.0 + luma(d));
  return (a * wa + b * wb + c * wc + d * wd) / (wa + wb + wc + wd);
}

void main() {
  vec2 t = uTexel;
  vec3 A = texture(uSrc, vUv + t * vec2(-2.0, 2.0)).rgb;
  vec3 B = texture(uSrc, vUv + t * vec2(0.0, 2.0)).rgb;
  vec3 C = texture(uSrc, vUv + t * vec2(2.0, 2.0)).rgb;
  vec3 D = texture(uSrc, vUv + t * vec2(-2.0, 0.0)).rgb;
  vec3 E = texture(uSrc, vUv).rgb;
  vec3 F = texture(uSrc, vUv + t * vec2(2.0, 0.0)).rgb;
  vec3 G = texture(uSrc, vUv + t * vec2(-2.0, -2.0)).rgb;
  vec3 H = texture(uSrc, vUv + t * vec2(0.0, -2.0)).rgb;
  vec3 I = texture(uSrc, vUv + t * vec2(2.0, -2.0)).rgb;
  vec3 J = texture(uSrc, vUv + t * vec2(-1.0, 1.0)).rgb;
  vec3 K = texture(uSrc, vUv + t * vec2(1.0, 1.0)).rgb;
  vec3 L = texture(uSrc, vUv + t * vec2(-1.0, -1.0)).rgb;
  vec3 M = texture(uSrc, vUv + t * vec2(1.0, -1.0)).rgb;
  vec3 c;
  if (uKaris == 1) {
    c = karis(J, K, L, M) * 0.5
      + karis(A, B, D, E) * 0.125 + karis(B, C, E, F) * 0.125
      + karis(D, E, G, H) * 0.125 + karis(E, F, H, I) * 0.125;
  } else {
    c = E * 0.125 + (A + C + G + I) * 0.03125 + (B + D + F + H) * 0.0625 + (J + K + L + M) * 0.125;
  }
  o = vec4(max(c, 0.0), 1.0);
}
