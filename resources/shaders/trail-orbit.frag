// 残像の軌道：前のフレーム（u_prev）を少し拡大して薄めると、光が外へ流れて消えていく。
// Shadertoy 形式なら iChannel1 でも同じものが読める
uniform float u_decay;

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec2 c = (gl_FragCoord.xy * 2.0 - u_resolution) / u_resolution.y;
  vec2 pu = 0.5 + (uv - 0.5) * (0.985 - u_bass * 0.01);
  vec3 prev = texture(u_prev, pu).rgb * u_decay;
  float a = u_time * 1.3;
  vec2 p1 = vec2(cos(a), sin(a * 1.3)) * 0.55;
  vec2 p2 = -p1.yx * 0.8;
  float d = min(length(c - p1), length(c - p2));
  float dotv = smoothstep(0.03 + u_beat * 0.05, 0.0, d);
  vec3 col = 0.5 + 0.5 * cos(6.2831853 * (u_hue + u_time * 0.05 + vec3(0.0, 0.33, 0.67)));
  fragColor = vec4(max(prev, col * dotv * 1.4), 1.0);
}
