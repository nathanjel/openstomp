#include "Patch.h"

#ifndef FXPATCH_SELECTED_EFFECT_HEADER
#error "FXPATCH_SELECTED_EFFECT_HEADER must be defined by the build."
#endif

#include FXPATCH_SELECTED_EFFECT_HEADER

Patch* Patch::getInstance()
{
    return createSelectedEffect();
}
