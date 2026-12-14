// Buffer A：光る粒の軌跡を描きためる。iChannel0 = 自分の前のフレーム
void mainImage(out vec4 c, vec2 f) {
  vec2 uv = f / iResolution.xy;
  vec2 p = (f - 0.5 * iResolution.xy) / iResolution.y;
  // 前のフレームを少し回して少し縮めて読む → 渦になって残る
  vec2 q = (uv - 0.5) * rot(0.004) * 0.995 + 0.5;
  vec3 prev = texture(iChannel0, q).rgb * 0.94;
  vec3 add = vec3(0.0);
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    vec2 o = vec2(cos(iTime * (0.6 + fi * 0.13) + fi * 1.7), sin(iTime * (0.8 + fi * 0.11) + fi * 2.3)) * (0.25 + 0.15 * u_bass);
    add += pal(fi / 6.0 + iTime * 0.05 + u_hue) * 0.00006 / (dot(p - o, p - o) + 0.0002) * (0.4 + u_beat);
  }
  c = vec4(prev + add, 1.0);
}
