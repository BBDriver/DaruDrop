/*{
  "DESCRIPTION": "確認用：音に反応する輪（1パス・いろいろな入力）",
  "CREDIT": "DaruDrop",
  "ISFVSN": "2",
  "CATEGORIES": ["Generator", "Audio"],
  "INPUTS": [
    { "NAME": "speed", "TYPE": "float", "MIN": 0.0, "MAX": 4.0, "DEFAULT": 1.0 },
    { "NAME": "rings", "TYPE": "float", "MIN": 2.0, "MAX": 40.0, "DEFAULT": 12.0 },
    { "NAME": "tint", "TYPE": "color", "DEFAULT": [0.2, 0.6, 1.0, 1.0] },
    { "NAME": "invert", "TYPE": "bool", "DEFAULT": false },
    { "NAME": "shape", "TYPE": "long", "VALUES": [0, 1, 2], "LABELS": ["円", "四角", "ひし形"], "DEFAULT": 0 },
    { "NAME": "center", "TYPE": "point2D", "DEFAULT": [0.5, 0.5], "MIN": [0.0, 0.0], "MAX": [1.0, 1.0] },
    { "NAME": "fft", "TYPE": "audioFFT" },
    { "NAME": "wave", "TYPE": "audio" }
  ]
}*/

float dist(vec2 p) {
  if (shape == 1) return max(abs(p.x), abs(p.y));
  if (shape == 2) return abs(p.x) + abs(p.y);
  return length(p);
}

void main() {
  vec2 uv = isf_FragNormCoord;
  vec2 p = (uv - center) * vec2(RENDERSIZE.x / RENDERSIZE.y, 1.0);
  float d = dist(p);
  float bass = IMG_NORM_PIXEL(fft, vec2(0.05, 0.0)).r;
  float w = IMG_NORM_PIXEL(wave, vec2(uv.x, 0.0)).r - 0.5;
  float r = 0.5 + 0.5 * sin(d * rings - TIME * speed * 4.0 + bass * 6.0);
  vec4 col = tint * r + vec4(vec3(smoothstep(0.01, 0.0, abs(uv.y - 0.5 - w * 0.5))), 0.0);
  if (invert) col.rgb = 1.0 - col.rgb;
  gl_FragColor = vec4(col.rgb, 1.0);
}
