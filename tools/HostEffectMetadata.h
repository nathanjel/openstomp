#pragma once

#include "../source/Patch.h"

#include <array>
#include <optional>
#include <span>
#include <string_view>

struct HostEffectParameterInfo
{
    std::string_view name;
    std::string_view description;
};

struct HostEffectPreset
{
    std::string_view name;
    std::string_view description;
    std::array<std::optional<float>, endless::kParams> params;
    std::optional<float> tapBpm;
};

struct HostEffectCompiledAssetInfo
{
    std::string_view category;
    std::string_view id;
    std::string_view label;
    std::string_view sourcePath;
    size_t sampleCount;
};

struct HostEffectMetadata
{
    std::string_view effectName;
    std::string_view buildVariant;
    std::array<HostEffectParameterInfo, endless::kParams> parameters;
    std::span<const HostEffectPreset> presets;
    std::span<const HostEffectCompiledAssetInfo> compiledAssets;
};

const HostEffectMetadata& getHostEffectMetadata();
