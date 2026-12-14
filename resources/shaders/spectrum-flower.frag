// スペクトラムの花：角度ごとに周波数の強さ（u_spectrum の1行目）を読み、花びらの長さにする。
// 真ん中の輪は波形（2行目）。Shadertoy 形式なら iChannel0 でも同じものが読める
void main() {
  vec2 uv = (gl_FragCoord.xy * 2.0 - u_resolution) / u_resolution.y;
  float r = length(uv);
  float a = abs(atan(uv.y, uv.x)) / 3.14159265;
  float s = texture(u_spectrum, vec2(a * 0.65 + 0.005, 0.25)).r;
  float petal = smoothstep(0.012, 0.0, r - (0.12 + s * 0.8)) * smoothstep(0.08, 0.12, r);
  float w = texture(u_spectrum, vec2(fract(atan(uv.y, uv.x) / 6.2831853 + 0.5), 0.75)).r;
  float ring = smoothstep(0.01, 0.0, abs(r - (0.08 + (w - 0.5) * 0.06)));
  vec3 col = 0.5 + 0.5 * cos(6.2831853 * (u_hue + a * 0.6 + vec3(0.0, 0.33, 0.67)));
  fragColor = vec4(col * petal * (0.55 + 0.6 * u_beat) + vec3(ring), 1.0);
}
