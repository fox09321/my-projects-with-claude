#version 300 es
// =============================================================================
// Re-sombreamento a partir do cache de geodésicas.
// Com a câmera parada as geodésicas não mudam: só a textura do disco (que gira) e os
// parâmetros de emissão. Este passe lê os dois primeiros cruzamentos gravados pelo
// traçador (variante GBUFFER) e recalcula só a emissão — ordens de grandeza mais barato,
// o que permite animar o disco em resolução cheia até no celular.
// =============================================================================
precision highp float;
precision highp int;
precision highp sampler2D;

out vec4 fragColor;

uniform sampler2D uG0;   // r₁, φ₁, r₂, φ₂
uniform sampler2D uG1;   // t₁, g₁, cos i₁, ordem₁
uniform sampler2D uG2;   // t₂, g₂, cos i₂, ordem₂
uniform sampler2D uG3;   // céu (rgb), estado

//@include common

void main() {
  gA = uSpin; gA2 = gA * gA;
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec4 g0 = texelFetch(uG0, px, 0), g1 = texelFetch(uG1, px, 0);
  vec4 g2 = texelFetch(uG2, px, 0), g3 = texelFetch(uG3, px, 0);
  vec3 acc = vec3(0.0);
  float trans = 1.0;
  vec3 I; float alpha;
  if (g0.x > 0.0) {
    diskEmission(g0.x, g0.y, g1.x, g1.y, g1.z, I, alpha);
    acc += alpha * I;
    trans *= 1.0 - alpha;
    if (g0.z > 0.0) {
      diskEmission(g0.z, g0.w, g2.x, g2.y, g2.z, I, alpha);
      acc += trans * alpha * I;
      trans *= 1.0 - alpha;
    }
  }
  vec3 col = acc + trans * g3.rgb;   // g3.rgb já é zero se o raio não escapou
  col = clamp(col, 0.0, 30000.0);
  if (!(col.r >= 0.0 && col.g >= 0.0 && col.b >= 0.0)) col = vec3(0.0);
  fragColor = vec4(col, 1.0);
}
