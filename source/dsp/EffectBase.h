#pragma once

#include "../Patch.h"

namespace fxdsp
{
class EffectBase : public Patch
{
  public:
    void handleAction(int /* actionIdx */) override {}

  protected:
    void applyDefaultParameterValues()
    {
        for (int paramIdx = 0; paramIdx < endless::kParams; ++paramIdx)
        {
            setParamValue(paramIdx, getParameterMetadata(paramIdx).defaultValue);
        }
    }
};
}
