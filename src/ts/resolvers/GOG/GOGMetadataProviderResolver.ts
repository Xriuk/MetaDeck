import { ModuleResolver } from "../../modules/Resolver";
import type { MetadataModule } from "../../modules/metadata/MetadataModule";

// Separates plaform (gog, epic, origin, ...) from the actual game id in a string
export const separator = "$GOG$";

export abstract class GOGMetadataProviderResolver<Identifier extends "gog_nsl" | "gog_junk" | "gog_heroic">
	extends ModuleResolver<Identifier, MetadataModule>{
	
}