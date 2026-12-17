/*{
  "DESCRIPTION": "確認用：残像（2パス・PERSISTENT のバッファ）",
  "ISFVSN": "2",
  "CATEGORIES": ["Generator"],
  "INPUTS": [
    { "NAME": "decay", "TYPE": "float", "MIN": 0.5, "MAX": 0.99, "DEFAULT": 0.92 },
    { "NAME": "dotColor", "TYPE": "color", "DEFAULT": [1.0, 0.4, 0.1, 1.0] }
  ],
  "PASSES": [
    { "TARGET": "trailBuffer", "PERSISTENT": true, "FLOAT": true },
    {}
  ]
}*/

void main() {
  vec2 uv = isf_FragNormCoord;
  if (PASSINDEX == 0) {
    vec2 pos = vec2(0.5) + 0.35 * vec2(cos(TIME * 1.3), sin(TIME * 1.7));
    float spot = smoothstep(0.04, 0.0, length((uv - pos) * vec2(RENDERSIZE.x / RENDERSIZE.y, 1.0)));
    vec4 prev = IMG_THIS_NORM_PIXEL(trailBuffer) * decay;
    gl_FragColor = max(prev, dotColor * spot);
  } else {
    vec4 t = IMG_NORM_PIXEL(trailBuffer, uv);
    vec2 px = IMG_SIZE(trailBuffer);
    vec4 n = IMG_PIXEL(trailBuffer, uv * px + vec2(2.0, 0.0));
    gl_FragColor = vec4(t.rgb + n.rgb * 0.3, 1.0);
  }
}
