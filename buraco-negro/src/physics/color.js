/*
 * color.js — Cor e brilho de um corpo negro como o olho humano veria.
 *
 * Em vez de um ajuste empírico (ex.: Tanner Helland), integramos o espectro de Planck
 * B_λ(T) contra as funções de correspondência de cor CIE 1931 (observador padrão 2°)
 * e convertemos XYZ → sRGB linear (iluminante D65). Isso dá, ao mesmo tempo:
 *   • a cromaticidade correta (vermelho-alaranjado a ~2000 K, branco perto de 6500 K,
 *     azulado acima de ~10 000 K);
 *   • a luminância visível correta, que cresce exponencialmente no regime de Wien
 *     e só linearmente (∝ T) no regime de Rayleigh–Jeans.
 *
 * Fato importante usado pelo shader: um corpo negro de temperatura T visto com fator de
 * deslocamento espectral g = ν_obs/ν_em aparece EXATAMENTE como um corpo negro de
 * temperatura g·T (pois I_ν/ν³ é invariante). Assim cor + beaming relativístico saem de
 * uma única consulta à tabela: LUT(g·T).
 *
 * Funções CIE aproximadas por gaussianas por partes: Wyman, Sloan & Shirley (2013),
 * "Simple Analytic Approximations to the CIE XYZ Color Matching Functions", JCGT 2(2).
 */
const BlackbodyColor = (() => {
  'use strict';

  const h = 6.62607015e-34, c = 299792458, kB = 1.380649e-23;

  function g(x, mu, s1, s2) {
    const t = (x - mu) / (x < mu ? s1 : s2);
    return Math.exp(-0.5 * t * t);
  }

  /** Funções de correspondência de cor CIE 1931 (λ em nm). */
  function cmf(l) {
    return [
      1.056 * g(l, 599.8, 37.9, 31.0) + 0.362 * g(l, 442.0, 16.0, 26.7) - 0.065 * g(l, 501.1, 20.4, 26.2),
      0.821 * g(l, 568.8, 46.9, 40.5) + 0.286 * g(l, 530.9, 16.3, 31.1),
      1.217 * g(l, 437.0, 11.8, 36.0) + 0.681 * g(l, 459.0, 26.0, 13.8),
    ];
  }

  /** Radiância espectral de Planck B_λ(T) em W·sr⁻¹·m⁻³. */
  function planck(lambdaMeters, T) {
    const x = h * c / (lambdaMeters * kB * T);
    if (x > 700) return 0;
    return 2 * h * c * c / Math.pow(lambdaMeters, 5) / Math.expm1(x);
  }

  /** XYZ (não normalizado) de um corpo negro a temperatura T, integrando de 360 a 830 nm. */
  function xyz(T) {
    let X = 0, Y = 0, Z = 0;
    for (let l = 360; l <= 830; l += 1) {
      const B = planck(l * 1e-9, T);
      const [xb, yb, zb] = cmf(l);
      X += B * xb; Y += B * yb; Z += B * zb;
    }
    return [X, Y, Z];
  }

  /** XYZ → sRGB linear (D65), IEC 61966-2-1. */
  function xyzToLinearSRGB([X, Y, Z]) {
    return [
      3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z,
      -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z,
      0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z,
    ];
  }

  const Y6500 = xyz(6500)[1];

  /**
   * Cor sRGB linear de um corpo negro com luminância relativa ao de 6500 K.
   * Componentes negativas (fora do gamut sRGB, típicas abaixo de ~2000 K) são cortadas.
   */
  function rgb(T) {
    const v = xyzToLinearSRGB(xyz(T));
    return v.map(x => Math.max(x, 0) / Y6500);
  }

  /** Cromaticidade com luminância (Y) unitária. */
  function chroma(T) {
    const XYZ = xyz(T);
    const v = xyzToLinearSRGB(XYZ);
    return v.map(x => Math.max(x, 0) / XYZ[1]);
  }

  /**
   * Tabela para o shader: N entradas uniformes em log10(T) ∈ [l0, l1].
   * Cada texel RGBA guarda (r, g, b) com luminância unitária e, em A, log2(Y/Y₆₅₀₀).
   * Interpolar log2(Y) linearmente equivale a interpolar a luminância geometricamente,
   * o que é muito mais fiel no regime de Wien (crescimento exponencial).
   */
  function buildLUT(N = 1024, l0 = 2.7, l1 = 7.7) {
    const data = new Float32Array(N * 4);
    for (let i = 0; i < N; i++) {
      const T = Math.pow(10, l0 + (l1 - l0) * i / (N - 1));
      const XYZ = xyz(T);
      const v = xyzToLinearSRGB(XYZ);
      const Y = Math.max(XYZ[1], 1e-300);
      data[i * 4 + 0] = Math.max(v[0], 0) / Y;
      data[i * 4 + 1] = Math.max(v[1], 0) / Y;
      data[i * 4 + 2] = Math.max(v[2], 0) / Y;
      data[i * 4 + 3] = Math.max(Math.log2(Y / Y6500), -126);
    }
    return { data, N, log10Min: l0, log10Max: l1 };
  }

  /** Luminância relativa (Y/Y₆₅₀₀) de um corpo negro — usada para normalizar a exposição. */
  function relativeLuminance(T) {
    return xyz(T)[1] / Y6500;
  }

  return { cmf, planck, xyz, xyzToLinearSRGB, rgb, chroma, buildLUT, relativeLuminance };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = BlackbodyColor;
