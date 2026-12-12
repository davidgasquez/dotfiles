{ llmAgents, ... }:

{
  programs.codex = {
    enable = true;
    package = llmAgents.codex;
    mutableSettings = true;
    settings = {
      model = "gpt-6.2-sol";
      model_reasoning_effort = "high";
      service_tier = "ultrafast";
      sandbox_mode = "danger-full-access";
      approval_policy = "never";
      web_search = "live";
      apps = {
        connector_openai_hotline.enabled = false;
        connector_openai_safety_settings.enabled = false;
        connector_openai_chatgpt_pets.enabled = false;
      };
    };
  };
}
