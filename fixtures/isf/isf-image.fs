/*{
  "DESCRIPTION": "確認用：重ねた画像を揺らす（image 入力）",
  "ISFVSN": "2",
  "CATEGORIES": ["Distortion Effect"],
  "INPUTS": [
    { "NAME": "inputImage", "TYPE": "image" },
    { "NAME": "amount", "TYPE": "float", "MIN": 0.0, "MAX": 0.1, "DEFAULT": 0.02 }
  ]
}*/

void main() {
  vec2 uv = isf_FragNormCoord;
  uv.x += sin(uv.y * 30.0 + TIME * 3.0) * amount;
  gl_FragColor = IMG_NORM_PIXEL(inputImage, uv) + vec4(0.05, 0.0, 0.1, 0.0);
}
