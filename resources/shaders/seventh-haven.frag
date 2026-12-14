// SEVENTH HAVEN：文字が3段で流れ、拍でバチバチ光る
// 文字は太い線の組み合わせで描いている（使っている文字は S E V N T H A）。
// 拍の頭で：段の反転・横の帯のずれ・RGB の分かれ・段の点滅・稲妻の線。低音で RGB の分かれが広がり、高音で文字のふちに電気が走る
uniform float u_speed;   // 流れる速さ（0 で止まる）
uniform float u_glitch;  // 拍でのずれ・点滅の強さ
uniform float u_trail;   // 残像の長さ
uniform vec3 u_tint;     // 差し色

// 文字列：0=S 1=E 2=V 3=N 4=T 5=H 6=A、-1 は空白
const int LEN = 14;
const int TXT[14] = int[14](0, 1, 2, 1, 3, 4, 5, -1, 5, 6, 2, 1, 3, -1);

// 1文字の箱：幅 0.62 × 高さ 1、次の文字までの送り 0.84
const float GW = 0.62;
const float ADV = 0.84;
const float TH = 0.16;           // 線の太さ
const float L = 0.08, R = 0.54, B = 0.08, T = 0.92, M = 0.5;

float hash11(float n) { return fract(sin(n * 127.1 + 0.3) * 43758.5453); }
float hash21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

float sdBox(vec2 p, vec2 b) {
  vec2 d = abs(p) - b;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}

// 角の立った太線（a から b まで。端も太さの半分だけ伸ばして、角がきれいにつながるようにする）
float seg(vec2 p, vec2 a, vec2 b) {
  vec2 d = b - a;
  float l = length(d);
  d /= l;
  vec2 q = p - (a + b) * 0.5;
  q = vec2(dot(q, d), d.x * q.y - d.y * q.x);
  q = abs(q) - vec2(l + TH, TH) * 0.5;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
}

float glyph(int c, vec2 p) {
  float d = 1e3;
  if (c == 0) {        // S
    d = min(d, seg(p, vec2(R, T), vec2(L, T)));
    d = min(d, seg(p, vec2(L, T), vec2(L, M)));
    d = min(d, seg(p, vec2(L, M), vec2(R, M)));
    d = min(d, seg(p, vec2(R, M), vec2(R, B)));
    d = min(d, seg(p, vec2(R, B), vec2(L, B)));
  } else if (c == 1) { // E
    d = min(d, seg(p, vec2(L, B), vec2(L, T)));
    d = min(d, seg(p, vec2(L, T), vec2(R, T)));
    d = min(d, seg(p, vec2(L, M), vec2(0.46, M)));
    d = min(d, seg(p, vec2(L, B), vec2(R, B)));
  } else if (c == 2) { // V
    d = min(d, seg(p, vec2(L, T), vec2(GW * 0.5, B)));
    d = min(d, seg(p, vec2(GW * 0.5, B), vec2(R, T)));
  } else if (c == 3) { // N
    d = min(d, seg(p, vec2(L, B), vec2(L, T)));
    d = min(d, seg(p, vec2(L, T), vec2(R, B)));
    d = min(d, seg(p, vec2(R, B), vec2(R, T)));
  } else if (c == 4) { // T
    d = min(d, seg(p, vec2(L - 0.04, T), vec2(R + 0.04, T)));
    d = min(d, seg(p, vec2(GW * 0.5, T), vec2(GW * 0.5, B)));
  } else if (c == 5) { // H
    d = min(d, seg(p, vec2(L, B), vec2(L, T)));
    d = min(d, seg(p, vec2(R, B), vec2(R, T)));
    d = min(d, seg(p, vec2(L, M), vec2(R, M)));
  } else if (c == 6) { // A（角ばった形）
    d = min(d, seg(p, vec2(L, B), vec2(L, T)));
    d = min(d, seg(p, vec2(L, T), vec2(R, T)));
    d = min(d, seg(p, vec2(R, T), vec2(R, B)));
    d = min(d, seg(p, vec2(L, M), vec2(R, M)));
  }
  // 斜めの線の先を、箱の上下でまっすぐ切る
  return max(d, sdBox(p - vec2(GW * 0.5, 0.5), vec2(GW * 0.5, 0.5)));
}

// 1段の文字の距離。x は文字の単位（送り 0.84 で1文字）、y は 0〜1 が文字の高さ
float rowText(float x, float y) {
  float cell = floor(x / ADV);
  int i = int(mod(cell, float(LEN)));
  int c = TXT[i];
  if (c < 0) return 1e3;
  return glyph(c, vec2(x - cell * ADV, y));
}

void main() {
  vec2 res = u_resolution;
  vec2 uv = (gl_FragCoord.xy - 0.5 * res) / res.y;   // 縦が -0.5〜0.5
  float t = u_time;
  float hit = u_beat;                                 // 拍の頭で 1、すぐ減る
  float seed = floor(t * 12.0);                       // ちらつきの乱数（1秒に12回変わる）
  float beatNo = floor(t * max(u_bpm, 1.0) / 60.0);   // おおよその拍の番号（段の反転を選ぶのに使う）
  float g = u_glitch * (0.15 + hit);

  // 横の帯ごとのずれ（拍の頭で大きく）
  float band = floor(uv.y * 26.0);
  float shift = 0.0;
  if (hash21(vec2(band, seed)) > 0.74) shift = (hash21(vec2(band, seed + 3.1)) - 0.5) * 0.4 * g;
  // 拍で画面ごと少し縦にガクッとずれる
  uv.y += (hash11(seed) - 0.5) * 0.05 * hit * u_glitch;

  const float ROW = 0.29;    // 段の間隔
  const float GH = 0.22;     // 文字の高さ
  float split = (0.003 + 0.02 * u_bass + 0.025 * hit * u_glitch) / GH;   // RGB の分かれ（文字の単位）
  float px = 1.3 / (res.y * GH);                                         // 1ピクセル（文字の単位）

  vec3 col = vec3(0.0);
  for (int r = 0; r < 3; r++) {
    float fr = float(r);
    float cy = (1.0 - fr) * ROW;
    float ly = (uv.y - cy) / GH + 0.5;
    if (ly < -0.5 || ly > 1.5) continue;
    // 真ん中の段は逆向きに、少し速く流す
    float dir = r == 1 ? -1.0 : 1.0;
    float x0 = (uv.x + shift) / GH + dir * t * u_speed * (r == 1 ? 2.2 : 1.6) + fr * 3.7;
    float dR = rowText(x0 - split, ly);
    float dG = rowText(x0, ly);
    float dB = rowText(x0 + split, ly);

    // 外の段は輪郭、真ん中は塗り。強い拍で入れ替わる
    bool outline = (r != 1) != (hit > 0.6 && hash11(seed + fr * 5.0) > 0.45);
    vec3 m = outline
      ? vec3(smoothstep(px, 0.0, abs(dR) - 0.028), smoothstep(px, 0.0, abs(dG) - 0.028), smoothstep(px, 0.0, abs(dB) - 0.028))
      : vec3(smoothstep(px, 0.0, dR), smoothstep(px, 0.0, dG), smoothstep(px, 0.0, dB));

    // 段の点滅（拍の頭で、点いたり消えたり）
    float flick = mix(1.0, step(0.3, hash11(seed * 1.7 + fr)), min(1.0, 0.9 * hit * u_glitch));
    vec3 rowCol = m * flick;

    // 段の反転：帯を白く塗って文字を抜く（拍ごとに選ぶ）
    float inv = step(0.72, hash11(beatNo * 3.0 + fr * 7.0)) * step(0.25, hit);
    float bandMask = step(abs(uv.y - cy), ROW * 0.5 - 0.006);
    rowCol = mix(rowCol, (1.0 - m) * bandMask, inv);

    // バチバチ：文字のふちを、ところどころ電気が走る（高音で強く）
    float spark = step(0.62, hash21(vec2(floor(x0 * 5.0 + ly * 3.0), seed)));
    rowCol += u_tint * exp(-abs(dG) * 45.0) * spark * (0.25 + u_high * 2.5);
    col += rowCol;
  }

  // 拍でときどき差し色に染める
  col = mix(col, vec3(col.g) * (u_tint * 1.6 + 0.15), step(0.75, hash11(beatNo + 11.0)) * hit * 0.8);

  // 稲妻の線：拍の頭に横一本
  float ly2 = (hash11(seed + 5.0) - 0.5) * 0.9;
  col += u_tint * 1.5 * smoothstep(0.005, 0.0, abs(uv.y - ly2)) * step(0.55, hit) * step(0.4, hash11(seed + 6.0));

  // 粒・残像・フラッシュ・走査線・周りを暗く
  col += (0.015 + 0.06 * u_high) * hash21(gl_FragCoord.xy + seed);
  // 残像は拍の直後だけ長く残す（ずっと残すと、流れる文字が重なって読めなくなる）。色は少し抜く
  vec3 prev = texture(u_prev, gl_FragCoord.xy / res).rgb;
  prev = mix(vec3(dot(prev, vec3(0.333))), prev, 0.4);
  col = max(col, prev * u_trail * (0.2 + 0.8 * hit));
  col += vec3(pow(hit, 6.0)) * 0.3 * u_glitch;
  col *= 0.9 + 0.1 * sin(gl_FragCoord.y * 3.14159);
  col *= 1.0 - 0.3 * dot(uv, uv);
  fragColor = vec4(col, 1.0);
}
