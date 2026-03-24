#include "../../tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
    {
        "default",
        "Default generated chain routing.",
        { 0.62f, 0.28f, 0.5f },
        120.0f,
    },
};

constexpr HostEffectMetadata kMetadata = {
    "tape_delay_bitcrush",
    {
      HostEffectParameterInfo{ "feedback", "How much delayed signal is fed back into the tape loop." },
      HostEffectParameterInfo{ "saturation", "Drive on the write head with tape-style soft saturation." },
      HostEffectParameterInfo{ "bitcrush", "Quantization depth reduction applied to the full signal path." },
    },
    kPresets,
};
}

const HostEffectMetadata& getHostEffectMetadata()
{
    return kMetadata;
}
