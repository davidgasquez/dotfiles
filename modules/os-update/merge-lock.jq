# Git supplies the base, origin/main and working tree, in that order.
# Treat each node as a unit: never splice a revision and a different hash.
def forward($base):
  .locked.type == "github" and
  (.locked.lastModified | type) == "number" and
  ($base.locked.lastModified | type) == "number" and
  .locked.lastModified > $base.locked.lastModified and
  .locked.rev != $base.locked.rev and
  (del(.locked.rev, .locked.narHash, .locked.lastModified) ==
   ($base | del(.locked.rev, .locked.narHash, .locked.lastModified)));

def merge($name; $base; $remote; $local):
  if $local == $base or $local == $remote then $remote
  elif $remote == $base then $local
  elif ($local | forward($base)) and ($remote | forward($base)) and
       $local.locked.lastModified != $remote.locked.lastModified
  then [$local, $remote] | max_by(.locked.lastModified)
  else error("conflicting flake.lock input: " + $name)
  end;

if length != 3 or (map(del(.nodes)) | unique | length) != 1 or .[0].version != 7
then error("incompatible flake.lock files") end |
. as [$base, $remote, $local] |
reduce (map(.nodes | keys[]) | unique[]) as $name
  ($base;
   .nodes[$name] = merge($name; $base.nodes[$name]; $remote.nodes[$name]; $local.nodes[$name]) |
   if .nodes[$name] == null then del(.nodes[$name]) end)
