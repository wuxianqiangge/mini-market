import {fail} from './security.js';
export function validateReview({score,text=''}={}){
 if(!Number.isInteger(score)||score<0||score>5)fail('请选择0至5分的整数满意度');
 if(typeof text!=='string')fail('评价须为纯文字');text=text.trim();
 if(Array.from(text).length>50)fail('评价最多50个字符');
 return {score,text};
}
