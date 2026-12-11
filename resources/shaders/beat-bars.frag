// 拍に合わせて光る縦のバー。拍の頭で全体が光り（u_beat）、拍の中の位置（u_beatPhase）で光の帯が左から右へ流れる。
// 拍がずれていないかを目で確かめるのにも使える。
// 使える値：u_time, u_resolution, u_bass, u_mid, u_high, u_level, u_beat, u_beatPhase, u_bpm（出力は fragColor）

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec3 blue = vec3(0.24, 0.42, 0.88);
  vec3 orange = vec3(0.90, 0.38, 0.18);

  // 16本のバー。高さは低音で伸びる
  float bars = 16.0;
  float i = floor(uv.x * bars);
  float inBar = fract(uv.x * bars);
  float h = 0.25 + 0.6 * u_bass * (0.6 + 0.4 * sin(i * 1.7 + u_time));
  float bar = step(0.12, inBar) * step(inBar, 0.88) * step(abs(uv.y - 0.5) * 2.0, h);

  // 拍の中の位置で流れる光の帯
  float sweep = smoothstep(0.08, 0.0, abs(uv.x - u_beatPhase));

  vec3 col = mix(blue, orange, uv.x) * bar * (0.35 + 0.65 * u_level);
  col += sweep * vec3(1.0) * 0.6;
  // 拍の頭のフラッシュ
  col += u_beat * 0.45;
  fragColor = vec4(col, 1.0);
}
