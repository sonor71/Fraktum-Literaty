// Access is independent of the public author verification badge.
// isAdmin is derived from the server's lit_admin_access response.
export function canUseStudio(user){
  return !!user && (user.isAdmin===true || (user.role==='author' && user.verified===true));
}
