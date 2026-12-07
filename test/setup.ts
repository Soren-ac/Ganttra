import { parse, stringify } from 'yaml'
import { setYamlCodec } from '@ganttra/core'
import { setPlatform } from '@ganttra/ui'
import { domPlatform } from '@ganttra/ui/dom-platform'
import '@ganttra/ui/dom-shim'

setYamlCodec({ parse, stringify })
if (typeof document !== 'undefined') setPlatform(domPlatform)
