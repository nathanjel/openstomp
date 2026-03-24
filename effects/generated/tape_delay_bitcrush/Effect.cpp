#include "Effect.h"

#include <array>
#include <cmath>

#undef FXPATCH_EFFECT_FACTORY_NAME
#define FXPATCH_EFFECT_FACTORY_NAME createGeneratedStage0
#define FXPATCH_WORKING_BUFFER_OFFSET 0
#define FXPATCH_WORKING_BUFFER_SIZE 144008
#include "../../handmade/tape_delay/Effect.cpp"
#undef FXPATCH_WORKING_BUFFER_SIZE
#undef FXPATCH_WORKING_BUFFER_OFFSET
#undef FXPATCH_EFFECT_FACTORY_NAME

#undef FXPATCH_EFFECT_FACTORY_NAME
#define FXPATCH_EFFECT_FACTORY_NAME createGeneratedStage1
#include "../../handmade/bitcrush/Effect.cpp"
#undef FXPATCH_EFFECT_FACTORY_NAME

Patch* createGeneratedStage0();
Patch* createGeneratedStage1();

class GeneratedChainEffect : public Patch
{
  public:
    void init() override
    {
        stages[0].patch = createGeneratedStage0();
        stages[1].patch = createGeneratedStage1();

        for (auto& stage : stages)
        {
            stage.patch->init();
        }

        stages[0].patch->setParamValue(2, 0.38f);

        setParamValue(0, 0.5f);
        setParamValue(1, 0.5f);
        setParamValue(2, 0.5f);
    }

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> buffer) override
    {
        for (auto& stage : stages)
        {
            stage.patch->setWorkingBuffer(buffer);
        }
    }

    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override
    {
        for (auto& stage : stages)
        {
            if (!stage.bypassed)
            {
                stage.patch->processAudio(audioBufferLeft, audioBufferRight);
            }
        }
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0: return ParameterMetadata{ 0.0f, 1.0f, 0.5f };
        case 1: return ParameterMetadata{ 0.0f, 1.0f, 0.5f };
        case 2: return ParameterMetadata{ 0.0f, 1.0f, 0.5f };
        default: return ParameterMetadata{ 0.0f, 1.0f, 0.0f };
        }
    }

    void setParamValue(int paramIdx, float value) override
    {
        switch (paramIdx)
        {
        case 0:
            stages[0].patch->setParamValue(0, value);
            break;
        case 1:
            stages[0].patch->setParamValue(1, value);
            break;
        case 2:
            stages[1].patch->setParamValue(0, value);
            break;
        default: break;
        }
    }

    void handleAction(int actionIdx) override
    {
        switch (actionIdx)
        {
        case 0:
            stages[0].patch->handleAction(0);
            break;
        case 1:
            stages[1].bypassed = !stages[1].bypassed;
            break;
        default:
            break;
        }
    }

    Color getStateLedColor() override
    {
        for (int stageIdx = static_cast<int>(stages.size()) - 1; stageIdx >= 0; --stageIdx)
        {
            if (!stages[static_cast<size_t>(stageIdx)].bypassed)
            {
                return stages[static_cast<size_t>(stageIdx)].patch->getStateLedColor();
            }
        }
        return Color::kDimWhite;
    }

  private:
    struct StageState
    {
        Patch* patch = nullptr;
        bool bypassed = false;
    };

    std::array<StageState, 2> stages{};
};

Patch* createSelectedEffect()
{
    static GeneratedChainEffect effect;
    return &effect;
}
