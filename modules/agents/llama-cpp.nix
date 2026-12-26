{ lib, pkgs, ... }:

let
  llama = pkgs.llama-cpp-vulkan;
  # 1.2.0 downloads these four sources during the sandboxed build. Use the
  # pins from ggml/src/ggml-vulkan/cmake/shaderc/sources.json until nixpkgs#605331.
  source =
    owner: repo: rev: hash:
    pkgs.fetchFromGitHub {
      inherit
        owner
        repo
        rev
        hash
        ;
    };
  shaderc =
    source "google" "shaderc" "b64fd42c4a2a9d501c47aca5d3571f7673a5e9cc"
      "sha256-T9+bpLgBQc3XmyMKL3l2Us6ZJ2d7LZJL/FpSCgA3OfE=";
  glslang =
    source "KhronosGroup" "glslang" "e1b562a8bed273a02f30b59b66a5d499793cede5"
      "sha256-Dg51nelPWj19Ug1Eo2NFerDoSxEB0mo8VWsRWkNgcn8=";
  tools =
    source "KhronosGroup" "SPIRV-Tools" "ef96ed763b43b59b33b31b362f09a02b729fa1c9"
      "sha256-EYMtZe3gcskWKgJ1VTS89poc/RyuzmcnJiOys5qfrwU=";
  headers =
    source "KhronosGroup" "SPIRV-Headers" "04fd3caa1e8267e4d95c806cad901181728e1006"
      "sha256-RFOwYoGsiGKwUWQqhq2cruLM5oZZPALShn2cR7aUwGw=";
  sources = pkgs.runCommand "llama-cpp-shaderc-sources" { } ''
    cp -r ${shaderc} "$out"
    chmod u+w "$out/third_party"
    ln -s ${glslang} "$out/third_party/glslang"
    ln -s ${tools} "$out/third_party/spirv-tools"
    ln -s ${headers} "$out/third_party/spirv-headers"
  '';
in
{
  services.llama-cpp = {
    enable = true;
    package =
      if
        llama.version == "1.2.0"
        && !lib.any (lib.hasInfix "GGML_VULKAN_SHADERC_SOURCE_DIR") llama.cmakeFlags
      then
        llama.overrideAttrs (old: {
          cmakeFlags = old.cmakeFlags ++ [
            (lib.cmakeFeature "GGML_VULKAN_SHADERC_SOURCE_DIR" sources.outPath)
          ];
        })
      else
        llama;
    settings = {
      models-max = 1;
      models-preset = (pkgs.formats.ini { }).generate "llama-cpp-models.ini" {
        "unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M" = {
          hf-repo = "unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M";
          spec-type = "draft-mtp";
          spec-draft-n-max = 3;
          spec-draft-sampling = "probabilistic";
          backend-sampling = true;
          flash-attn = "on";
          cache-type-k = "q8_0";
          cache-type-v = "q8_0";
          cache-type-k-draft = "q8_0";
          cache-type-v-draft = "q8_0";
          load-mode = "dio";
          fit-target = 2048;
          parallel = 1;
          min-p = 0.0;
        };
      };
      sleep-idle-seconds = 300;
    };
  };
  systemd.services.llama-cpp = {
    wantedBy = lib.mkForce [ ];
    environment.XDG_CACHE_HOME = "/var/cache/llama-cpp";
  };
}
