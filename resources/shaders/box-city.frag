// BOX CITY：光る窓のビルの間を飛ぶ（レイマーチング、G-5）
// 道の両側に高さの違う箱を並べる。窓は u_bass で明るくなる
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
vec3 pal(float t) { return 0.5 + 0.5 * cos(6.2831853 * (t + vec3(0.0, 0.33, 0.67))); }
float sdBox(vec3 p, vec3 b) { vec3 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0); }

float map(vec3 p) {
  vec2 id = floor(p.xz / 2.0);
  vec3 q = p;
  q.xz = mod(q.xz, 2.0) - 1.0;
  // 真ん中の 2 列は道（箱を置かない）
  float h = (0.3 + 2.2 * hash(id)) * step(1.0, abs(id.x + 0.5));
  float box = sdBox(q - vec3(0.0, -1.5 + h * 0.5, 0.0), vec3(0.55, h * 0.5 + 0.001, 0.55));
  return min(box, p.y + 1.5);
}

vec3 normal(vec3 p) {
  vec2 e = vec2(0.002, 0.0);
  return normalize(vec3(map(p + e.xyy) - map(p - e.xyy), map(p + e.yxy) - map(p - e.yxy), map(p + e.yyx) - map(p - e.yyx)));
}

void mainImage(out vec4 c, vec2 f) {
  vec2 uv = (f - 0.5 * iResolution.xy) / iResolution.y;
  float cam = mod(floor(u_beatTime / 4.0), 4.0);
  vec3 ro = vec3(sin(iTime * 0.3) * 0.4, -0.6 + cam * 0.25, iTime * 3.0);
  vec3 rd = normalize(vec3(uv.x, uv.y - 0.1, 1.3));
  float t = 0.0, d = 1.0;
  for (int i = 0; i < 80; i++) {
    d = map(ro + rd * t);
    if (d < 0.002 || t > 40.0) break;
    t += d * 0.9;
  }
  vec3 col = vec3(0.0);
  if (d < 0.01) {
    vec3 p = ro + rd * t;
    vec3 n = normal(p);
    col = vec3(0.04, 0.03, 0.08) * (0.5 + 0.5 * n.y);
    // 窓：壁の格子のうち、ランダムに半分を光らせる
    vec2 w = fract(vec2(p.x + p.z, p.y) * vec2(4.0, 6.0));
    float lit = step(0.5, hash(floor(vec2(p.x + p.z, p.y) * vec2(4.0, 6.0)))) * step(0.25, w.x) * step(0.3, w.y) * (1.0 - step(0.9, abs(n.y)));
    col += pal(hash(floor(p.xz / 2.0)) * 0.5 + 0.55 + u_hue) * lit * (0.5 + 0.8 * u_bass);
  }
  col = mix(col, vec3(0.06, 0.02, 0.1), 1.0 - exp(-t * 0.05));
  col += exp(-fract(u_beatTime) * 10.0) * 0.08 * step(3.0, mod(u_beatTime, 4.0));
  c = vec4(pow(col, vec3(0.4545)), 1.0);
}
