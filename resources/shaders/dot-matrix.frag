// 白地に黒い点の格子。点が低音（下段）・中音（中段）・高音（上段）で大きくなる。
// アプリの画面デザインに合わせたモノクロ＋青・オレンジ。

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  float cells = 36.0;
  vec2 grid = vec2(cells * u_resolution.x / u_resolution.y, cells);
  vec2 id = floor(uv * grid);
  vec2 f = fract(uv * grid) - 0.5;

  // 縦位置で帯域を割り当てる（下が低音）
  float row = id.y / grid.y;
  float band = row < 0.33 ? u_bass : (row < 0.66 ? u_mid : u_high);
  float wave = 0.5 + 0.5 * sin(id.x * 0.35 - u_time * 3.0 + row * 6.0);
  float size = 0.08 + 0.38 * band * (0.4 + 0.6 * wave);

  float d = length(f);
  float dotMask = smoothstep(size, size - 0.06, d);

  vec3 paper = vec3(0.96, 0.96, 0.95);
  vec3 ink = vec3(0.067);
  vec3 accent = row < 0.5 ? vec3(0.24, 0.42, 0.88) : vec3(0.90, 0.38, 0.18);
  vec3 dotCol = mix(ink, accent, smoothstep(0.55, 0.9, band));
  fragColor = vec4(mix(paper, dotCol, dotMask), 1.0);
}
