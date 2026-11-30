export class VoiceStore {
  constructor(pool){this.pool=pool;}

  async reserve(scope,target,actor){
    const {rows}=await this.pool.query(
      'select lit_private.voice_reserve($1,$2,$3,to_timestamp($4::double precision)) ticket',
      [scope,target,actor.id,actor.expiresAt/1000]);
    return rows[0].ticket;
  }

  async roster(){
    return (await this.pool.query('select * from lit_private.voice_roster()')).rows;
  }

  async refresh(seat){
    const {rows}=await this.pool.query('select lit_private.voice_refresh($1) ok',[seat]);
    return rows[0].ok===true;
  }

  async release(seat,actor=null,lastSeen=null){
    const {rows}=await this.pool.query('select lit_private.voice_release($1,$2,$3) ok',[seat,actor,lastSeen]);
    return rows[0].ok===true;
  }
}
