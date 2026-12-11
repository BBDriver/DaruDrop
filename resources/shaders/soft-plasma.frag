// ゆっくり流れるプラズマ。静かな区間向け。全体音量でわずかに明るくなる。

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution.y;
  float t = u_time * 0.15;

  float v = 0.0;
  v += sin(uv.x * 3.0 + t);
  v += sin((uv.y * 2.0 + t) * 1.3);
  v += sin((uv.x + uv.y) * 2.5 + t * 1.7);
  vec2 c = uv + vec2(sin(t * 0.7), cos(t * 0.5));
  v += sin(length(c) * 4.0 - t * 2.0);
  v *= 0.25;

  vec3 col = 0.5 + 0.5 * cos(6.2831 * (v + vec3(0.0, 0.12, 0.28)) + t);
  col = mix(vec3(0.96, 0.96, 0.95), col, 0.55 + 0.25 * u_mid);
  col *= 0.75 + 0.35 * u_level;
  fragColor = vec4(col, 1.0);
}
