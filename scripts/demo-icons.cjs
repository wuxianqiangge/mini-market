// Standalone vector drawings for the sample catalog. Run with Node after installing server dependencies.
const sharp = require('../server/node_modules/sharp');
const fs = require('node:fs');
const path = require('node:path');
const ink='#202042', white='#fff9df';
const circle=(x,y,r,color)=>'<circle cx="'+x+'" cy="'+y+'" r="'+r+'" fill="'+color+'" stroke="none"/>';
const shape=(d,color,sw=5)=>'<path d="'+d+'" fill="'+color+'" stroke="'+ink+'" stroke-width="'+sw+'"/>';
const sparkle=(x,y,s)=>'<g transform="translate('+x+' '+y+') scale('+s+')">'+shape('M0 -14Q1 -2 11 0Q1 2 0 14Q-1 2 -11 0Q-1 -2 0 -14Z',white,0)+'</g>';
function face(x,y,s=1) {
 return '<g transform="translate('+x+' '+y+') scale('+s+')">'+[-1,1].map(k=>
  circle(29*k,0,7,ink)+circle(29*k-2,-2,2.2,white)+
  '<ellipse cx="'+k*38+'" cy="13" rx="9" ry="4" stroke="none" fill="#fe8877"/>').join('')+
  shape('M-10 9Q-5 17 0 10Q5 17 10 9','none',3.5)+'</g>';
}
function mirrored(d,c) {
 return shape(d,c)+'<g transform="translate(320 0) scale(-1 1)">'+shape(d,c)+'</g>';
}
const dragon=mirrored('M103 168Q63 120 32 139Q48 153 43 176Q68 177 67 199Q81 188 103 203Z','#fc905d')+
 mirrored('M122 108Q81 97 90 55Q103 76 138 75Z','#ffdc6e')+
 shape('M160 249C101 249 70 214 84 165Q78 135 71 116Q99 115 113 123C117 88 155 71 166 47Q197 75 183 97Q222 93 239 74Q243 103 220 130C267 217 222 249 160 249Z','#ff6e57')+
 shape('M160 234C100 234 94 194 112 169Q124 149 147 147Q156 129 165 119Q179 142 197 147C242 165 221 234 160 234Z','#ffcf69',0)+face(160,178,1.13);
const seed=shape('M160 134Q140 109 160 83M158 98Q100 111 93 58Q160 45 158 98M159 96Q149 48 220 37Q229 90 159 96Z','#c5e977')+
 shape('M87 235L98 207Q51 187 73 149Q81 128 110 124Q137 86 174 106Q216 91 228 132Q267 155 241 190L219 210L232 242L191 234L160 249L127 232Z','#69cba6')+
 shape('M124 159Q160 145 196 159Q218 171 210 208Q171 236 112 209Q98 178 124 159Z','#ffecb4',0)+face(160,181,1.07)+circle(108,145,7,white)+circle(126,132,4,white);
const slime=shape('M160 244C42 244 65 187 90 141Q118 82 136 77Q168 38 192 69Q215 94 231 139C264 204 255 244 160 244Z','#9d91fb')+
 shape('M89 186Q161 241 238 175Q254 241 160 241Q75 240 89 186Z','#6866ce',0)+
 shape('M112 128Q125 99 144 92','none',0)+'<path stroke="white" stroke-width="13" d="M112 128Q125 99 144 92"/>'+
 circle(102,148,5,white)+face(160,164,1.35);
const moon=shape('M108 88L95 42L154 68L213 43L205 83Z','#f7977c')+
 circle(160,163,97,ink)+circle(160,163,92,'#f8ac47')+circle(160,163,81,ink)+circle(160,163,76,'#4a509f')+
 shape('M183 104Q137 142 171 173Q190 190 222 174C210 239 113 236 104 174Q96 97 183 104Z','#ffe282',4)+sparkle(196,142,1.55)+circle(129,165,6,ink)+circle(126,163,1.8,white)+
 shape('M138 178Q142 186 151 181','none',3);
const mascot=mirrored('M102 117Q56 28 111 43Q147 54 145 103Z','#f9b364')+
 shape('M160 86Q260 85 264 190Q267 266 160 263Q53 266 56 190Q60 85 160 86Z','#fff4ce')+face(160,177,1.65);
const cards=[
 ['home/card0','#f5ae78','#ffdc9a',dragon],['home/card1','#61bba9','#9ae5cb',seed],
 ['home/card2','#7398dc','#acc9fa',slime],['home/card3','#444978','#62699c',moon],
 ['avatar1','#e2af86','#ffce9c',mascot,192],['chat/avatar-demo','#89c5b7','#afe6dc',mascot,96]
];
async function draw([file,bg,disc,subject,width=340]){
 const contents = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 320" width="'+width+'" height="'+width+'" stroke-linecap="round" stroke-linejoin="round">'+
 '<rect width="320" height="320" fill="'+bg+'"/>'+circle(160,160,125,disc)+
 [[47,77,1],[246,47,.6],[265,100,1.2],[45,215,.65],[270,241,1],[86,275,.55]].map(v=>sparkle(...v)).join('')+
 '<ellipse cx="160" cy="263" rx="79" ry="10" fill="'+ink+'" opacity=".16"/>'+subject+'</svg>';
 const target=path.join(__dirname,'../static',file+'.png');
 fs.mkdirSync(path.dirname(target),{recursive:true});
 await sharp(Buffer.from(contents)).png({palette:true,colours:96,dither:0}).toFile(target);
}
Promise.all(cards.map(draw)).catch(e=>{console.error(e);process.exitCode=1;});

