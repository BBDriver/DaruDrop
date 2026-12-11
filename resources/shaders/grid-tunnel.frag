// Shadertoy 形式（mainImage）の例。格子のトンネルを進む。低音で速く、明るくなる。
// iTime / iResolution も使える。

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = (fragCoord - 0.5 * iResolution.xy) / iResolution.y;
  float r = max(length(uv), 0.001);
  float a = atan(uv.y, uv.x) / 6.2831;

  float speed = 0.6 + 1.6 * u_bass;
  float z = 0.35 / r + iTime * speed;
  vec2 tuv = vec2(a * 8.0, z);

  vec2 g = abs(fract(tuv) - 0.5);
  float line = smoothstep(0.47, 0.5, max(g.x, g.y));

  vec3 blue = vec3(0.24, 0.42, 0.88);
  vec3 orange = vec3(0.90, 0.38, 0.18);
  vec3 col = mix(blue, orange, step(0.5, fract(z * 0.25))) * line;
  col *= smoothstep(0.0, 0.6, r) * (0.4 + 1.2 * u_level);
  col += vec3(1.0) * smoothstep(0.12, 0.0, r) * u_bass;

  fragColor = vec4(col, 1.0);
}
