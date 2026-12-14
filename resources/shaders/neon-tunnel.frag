// NEON TUNNEL：回る光の輪のトンネルを飛ぶ（レイマーチング、G-5）
// u_beatTime で 4 拍ごとにカメラが傾き、u_bass で輪が太る
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
vec3 pal(float t) { return 0.5 + 0.5 * cos(6.2831853 * (t + vec3(0.0, 0.33, 0.67))); }

float sdTorus(vec3 p, vec2 t) { vec2 q = vec2(length(p.xy) - t.x, p.z); return length(q) - t.y; }

float map(vec3 p) {
  float k = floor(p.z / 1.5);
  vec3 q = p;
  q.z = mod(q.z, 1.5) - 0.75;
  q.xy *= rot(k * 0.4 + u_barTime * 0.3);
  float ring = sdTorus(q, vec2(2.0, 0.04 + u_bass * 0.04));
  // 輪の内側に、十字の細い梁
  vec3 b = abs(q) - vec3(2.0, 0.02, 0.02);
  float beam = length(max(b, 0.0)) + min(max(b.x, max(b.y, b.z)), 0.0);
  return min(ring, beam);
}

void mainImage(out vec4 c, vec2 f) {
  vec2 uv = (f - 0.5 * iResolution.xy) / iResolution.y;
  float cam = mod(floor(u_beatTime / 4.0), 4.0);
  uv *= rot((cam - 1.5) * 0.15);
  vec3 ro = vec3(0.0, 0.0, iTime * 3.0);
  vec3 rd = normalize(vec3(uv, 1.4));
  float t = 0.0, glow = 0.0;
  for (int i = 0; i < 64; i++) {
    float d = map(ro + rd * t);
    glow += 0.012 / (0.03 + abs(d));
    if (d < 0.002 || t > 30.0) break;
    t += d * 0.8;
  }
  vec3 col = pal(t * 0.03 + u_barTime * 0.02 + u_hue) * glow * 0.05 * (0.6 + 1.2 * u_beat);
  col = mix(col, vec3(0.02, 0.0, 0.05), 1.0 - exp(-t * 0.06));
  c = vec4(pow(col, vec3(0.4545)), 1.0);
}
