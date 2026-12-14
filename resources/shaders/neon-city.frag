// NEON CITY：8 小節ごとに場面（SCN）、4 拍ごとにカメラ（CAM）が変わる（G-3・G-5）
// 場面とカメラは u_barTime・u_beatTime から決めるので、曲のフレーズに合って切り替わる
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
float sdBox(vec3 p, vec3 b) { vec3 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0); }
float sdTorus(vec3 p, vec2 t) { vec2 q = vec2(length(p.xy) - t.x, p.z); return length(q) - t.y; }
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
vec3 pal(float t) { return 0.5 + 0.5 * cos(6.2831853 * (t + vec3(0.0, 0.33, 0.67))); }

float SCN;
float map(vec3 p) {
  if (SCN < 0.5) {
    vec3 q = p;
    float k = floor(q.z / 1.5);
    q.z = mod(q.z, 1.5) - 0.75;
    q.xy *= rot(k * 0.4 + u_barTime * 0.2);
    return min(sdTorus(q, vec2(2.0, 0.05)), sdBox(q, vec3(2.0, 0.03, 0.03)));
  } else if (SCN < 1.5) {
    vec2 id = floor(p.xz / 2.0);
    vec3 q = p;
    q.xz = mod(q.xz, 2.0) - 1.0;
    float h = (0.3 + 2.2 * hash(id)) * step(1.0, abs(id.x + 0.5));
    return min(sdBox(q - vec3(0.0, -1.5 + h * 0.5, 0.0), vec3(0.55, h * 0.5 + 0.001, 0.55)), p.y + 1.5);
  }
  vec3 q = p;
  q.z = mod(q.z, 3.0) - 1.5;
  float s = 1.0;
  for (int i = 0; i < 4; i++) {
    q = abs(q) - vec3(0.7, 0.5, 0.4);
    q.xy *= rot(0.5 + 0.1 * sin(u_barTime));
    q.xz *= rot(0.3);
    q *= 1.6;
    s *= 1.6;
  }
  return sdBox(q, vec3(0.25, 0.25, 0.9)) / s;
}

void mainImage(out vec4 c, vec2 f) {
  vec2 uv = (f - 0.5 * iResolution.xy) / iResolution.y;
  SCN = mod(floor(u_barTime / 8.0), 3.0);
  float CAM = mod(floor(u_beatTime / 4.0), 4.0);
  float z = iTime * 3.0;
  vec3 ro = vec3(0.0, 0.0, z), ta = vec3(0.0, 0.0, z + 3.0);
  if (CAM == 1.0) { ro.x += 0.8; ta.x -= 0.4; }
  else if (CAM == 2.0) { ro.y -= 0.9; ta.y += 0.8; }
  else if (CAM == 3.0) { ro += vec3(-0.9, 0.5, 0.0); ta += vec3(0.6, -0.3, 0.0); }
  vec3 fw = normalize(ta - ro), rt = normalize(cross(vec3(0.0, 1.0, 0.0), fw)), up = cross(fw, rt);
  uv *= rot(CAM == 1.0 ? 0.25 : CAM == 3.0 ? -0.2 : 0.0);
  vec3 rd = normalize(uv.x * rt + uv.y * up + 1.4 * fw);
  float t = 0.0, glow = 0.0, d = 1.0;
  for (int i = 0; i < 70; i++) {
    vec3 p = ro + rd * t;
    d = map(p);
    glow += 0.012 / (0.03 + abs(d));
    if (d < 0.002 || t > 30.0) break;
    t += d * 0.8;
  }
  vec3 base = pal(SCN * 0.3 + t * 0.02 + u_barTime * 0.01 + u_hue);
  vec3 col = base * glow * 0.05 * (0.6 + 1.2 * u_beat);
  col = mix(col, vec3(0.02, 0.0, 0.05), 1.0 - exp(-t * 0.06));
  col += exp(-fract(u_beatTime) * 12.0) * 0.12 * step(3.0, mod(u_beatTime, 4.0));
  c = vec4(pow(col, vec3(0.4545)), 1.0);
}
