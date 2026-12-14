// FOLD FRACTAL：折りたたんで増える箱のフラクタル（レイマーチング、G-5）
// fold は右の PARAMS で変えられる（拍で動かすこともできる）
uniform float fold;
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
vec3 pal(float t) { return 0.5 + 0.5 * cos(6.2831853 * (t + vec3(0.0, 0.33, 0.67))); }
float sdBox(vec3 p, vec3 b) { vec3 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0); }

float map(vec3 p) {
  vec3 q = p;
  q.z = mod(q.z, 3.0) - 1.5;
  float s = 1.0;
  for (int i = 0; i < 4; i++) {
    q = abs(q) - vec3(0.7, 0.5, 0.4);
    q.xy *= rot(fold + 0.1 * sin(u_barTime));
    q.xz *= rot(0.3);
    q *= 1.6;
    s *= 1.6;
  }
  return sdBox(q, vec3(0.25, 0.25, 0.9)) / s;
}

void mainImage(out vec4 c, vec2 f) {
  vec2 uv = (f - 0.5 * iResolution.xy) / iResolution.y;
  vec3 ro = vec3(0.0, 0.0, iTime * 2.0);
  vec3 rd = normalize(vec3(uv * rot(u_barTime * 0.1), 1.3));
  float t = 0.0, glow = 0.0;
  for (int i = 0; i < 72; i++) {
    float d = map(ro + rd * t);
    glow += 0.01 / (0.02 + abs(d));
    if (d < 0.001 || t > 20.0) break;
    t += d * 0.7;
  }
  vec3 col = pal(0.6 + t * 0.04 + u_hue) * glow * 0.04 * (0.5 + u_beat);
  col = mix(col, vec3(0.0), 1.0 - exp(-t * 0.08));
  c = vec4(pow(col, vec3(0.4545)), 1.0);
}
