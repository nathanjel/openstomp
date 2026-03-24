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

struct HostEffectMetadata
{
    std::string_view effectName;
    std::array<HostEffectParameterInfo, endless::kParams> parameters;
    std::span<const HostEffectPreset> presets;
};

const HostEffectMetadata& getHostEffectMetadata();
