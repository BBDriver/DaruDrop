// ゆっくり流れるプラズマ。静かな区間向け。全体音量でわずかに明るくなる。
// パラメータの例：u_flow（流れる速さ）は同名の JSON の params でスライダーになる。u_hue はオートVJが色相をずらす値。
uniform float u_flow;

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution.y;
  float t = u_time * 0.15 * u_flow;

  float v = 0.0;
  v += sin(uv.x * 3.0 + t);
  v += sin((uv.y * 2.0 + t) * 1.3);
  v += sin((uv.x + uv.y) * 2.5 + t * 1.7);
  vec2 c = uv + vec2(sin(t * 0.7), cos(t * 0.5));
  v += sin(length(c) * 4.0 - t * 2.0);
  v *= 0.25;

  vec3 col = 0.5 + 0.5 * cos(6.2831 * (v + u_hue + vec3(0.0, 0.12, 0.28)) + t);
  col = mix(vec3(0.96, 0.96, 0.95), col, 0.55 + 0.25 * u_mid);
  col *= 0.75 + 0.35 * u_level;
  fragColor = vec4(col, 1.0);
}
