import {recordLegal,legalVersion} from '../../server/src/legal.js';
export const legalAcceptance={serviceAccepted:true,privacyAccepted:true,adultConfirmed:true,serviceVersion:legalVersion,privacyVersion:legalVersion};
export async function acceptLegalFixture(db,user){
 if(new URL(process.env.DATABASE_URL||'postgres:///invalid').pathname!=='/mini_market_integration_test')throw Error('Consent fixture requires isolated database');
 await recordLegal(db,user.id,legalAcceptance);
 return Object.assign(user,{service_version:legalVersion,privacy_version:legalVersion,adult_declared_at:new Date()});
}
