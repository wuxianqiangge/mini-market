export function merchantScore({reviewSum,reviewCount,shipMs,shipCount},{ratingWeight,speedWeight}){
 if(!Number.isInteger(ratingWeight)||!Number.isInteger(speedWeight)||ratingWeight<0||speedWeight<0||ratingWeight+speedWeight!==100)throw Error('Ranking weights must sum to 100');
 const [sum,count,ms,samples]=[reviewSum,reviewCount,shipMs,shipCount].map(v=>{if(!/^\d+$/.test(String(v)))throw Error('Invalid ranking sample');return BigInt(v);});
 if(sum>count*5n)throw Error('Invalid review sum');
 const ratingNum=(sum+35n)*2000n,ratingDen=count+10n;
 const speedDen=(samples+5n)*172800000n;
 const elapsed=ms+5n*43200000n;
 const speedNum=(elapsed>=speedDen?0n:speedDen-elapsed)*10000n;
 const num=ratingNum*BigInt(ratingWeight)*speedDen+speedNum*BigInt(speedWeight)*ratingDen;
 const den=100n*ratingDen*speedDen;
 return Number((num+den/2n)/den);
}
