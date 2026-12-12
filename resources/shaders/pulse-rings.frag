// 低音で広がる同心円。中音で色が回り、高音で細かい粒が光る。
// 使える値：u_time, u_resolution, u_bass, u_mid, u_high, u_level, u_hue（出力は fragColor）
// パラメータ：u_rings（リングの細かさ）、u_tint（中心の色）。同名の JSON の params でスライダーになる
uniform float u_rings;
uniform vec3 u_tint;

// 色相を turn（0〜1 周）だけ回す
vec3 hueShift(vec3 c, float turn) {
  const vec3 k = vec3(0.57735);
  float a = turn * 6.2831;
  return c * cos(a) + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - cos(a));
}

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * u_resolution) / u_resolution.y;
  float r = length(uv);
  float a = atan(uv.y, uv.x);

  // 低音でリング全体が外へ押し出される
  float push = 0.25 * u_bass;
  float rings = sin(u_rings * (r - push) - u_time * 2.0);
  float band = smoothstep(0.55, 1.0, rings);

  // 中心の脈打つ円
  float core = smoothstep(0.16 + 0.22 * u_bass, 0.0, r);

  vec3 blue = vec3(0.24, 0.42, 0.88);
  vec3 orange = vec3(0.90, 0.38, 0.18);
  vec3 col = mix(blue, orange, 0.5 + 0.5 * sin(a * 2.0 + u_time * 0.4 + u_mid * 3.0));
  col *= band * (0.35 + 0.9 * u_level);
  col += core * mix(u_tint, vec3(1.0), 0.4);

  // 高音で細かい粒
  vec2 g = floor(gl_FragCoord.xy / 3.0);
  float spark = step(0.995 - 0.02 * u_high, hash(g + floor(u_time * 20.0)));
  col += spark * u_high * 0.8;

  col *= smoothstep(1.4, 0.2, r);
  col = hueShift(col, u_hue);
  fragColor = vec4(col, 1.0);
}
