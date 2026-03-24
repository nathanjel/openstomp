#include "../../tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
    {
        "push",
        "Circuit-style clipping with moderate gain and open tone.",
        { 0.32f, 0.62f, 0.66f },
        std::nullopt,
    },
    {
        "bite",
        "Sharper conduction and brighter post-filtering.",
        { 0.56f, 0.74f, 0.62f },
        std::nullopt,
    },
    {
        "fuzz edge",
        "Higher drive with denser clipping and slightly darker tone.",
        { 0.82f, 0.40f, 0.72f },
        std::nullopt,
    },
};

constexpr HostEffectMetadata kMetadata = {
    "diode_overdrive_circuit",
    {
      HostEffectParameterInfo{ "drive", "Gain into a solved antiparallel-diode clipping stage." },
      HostEffectParameterInfo{ "tone", "Input tightening and post-clipping filter brightness." },
      HostEffectParameterInfo{ "level", "Output level after the circuit-style clipper." },
    },
    kPresets,
};
}

const HostEffectMetadata& getHostEffectMetadata()
{
    return kMetadata;
}
