{
  home-manager.users.david.imports = [ ./base.nix ];

  # Let the agents handle MCP sign-in directly.
  environment.etc."t3code/policy.json".text = builtins.toJSON {
    schemaVersion = 1;
    organization = "NixOS";
    limits.mcpGateway = false;
  };
}
