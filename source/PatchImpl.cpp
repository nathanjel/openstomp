#include "Patch.h"
#include "SelectedEffect.h"

Patch* Patch::getInstance()
{
    return createSelectedEffect();
}
