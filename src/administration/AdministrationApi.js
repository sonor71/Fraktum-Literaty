import {rpc} from '../cloud.js';

export const administrationApi={
  access:()=>rpc('lit_admin_access'),
  read:(section,data={})=>rpc('lit_admin_read',{p_section:section,p_data:data}),
  write:(action,data,operation)=>rpc('lit_admin_write',{p_action:action,p_operation:operation,p_data:data}),
  account:(action,data={},operation=null)=>rpc('lit_account_portal',{p_action:action,p_operation:operation,p_data:data}),
  notice:()=>rpc('lit_platform_notice')
};
