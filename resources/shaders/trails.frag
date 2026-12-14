// TRAILS：Buffer A に描きためた光の軌跡を、にじませて仕上げる（G-2 の見本）
// iChannel0 = Buffer A（trails.json の "passes"）
void mainImage(out vec4 c, vec2 f) {
  vec2 uv = f / iResolution.xy;
  vec2 px = 1.0 / iResolution.xy;
  vec3 a = texture(iChannel0, uv).rgb;
  vec3 b = vec3(0.0);
  for (int i = -3; i <= 3; i++)
    for (int j = -3; j <= 3; j++) b += texture(iChannel0, uv + vec2(i, j) * px * 3.0).rgb;
  vec3 col = a + b / 49.0 * 0.8;
  col = 1.0 - exp(-col * 1.2);
  c = vec4(col, 1.0);
}
