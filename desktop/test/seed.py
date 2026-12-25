"""Copy only explicitly selected model definitions to an isolated test home."""
import os
import sys
from pathlib import Path

from app.backends.ms_agent import bootstrap, models, providers
from app.schemas.model import ModelCreate
from app.schemas.provider import ProviderCreate, ProviderUpdate

destination = Path(sys.argv[1])
destination.mkdir(mode=0o700, exist_ok=False)
selected = []
for item in os.environ['DESKTOP_LIVE_MODELS'].split(','):
    provider, name = item.split('/', 1)
    assert name in {model.name for model in models.list_models(provider)}
    url, protocol, key = providers.get_provider_secret(provider)
    assert key and url
    selected.append((provider, name, url, protocol, key))

os.environ['MS_AGENT_HOME'] = str(destination)
bootstrap.bootstrap()
for provider, name, url, protocol, key in selected:
    if not any(p.id == provider for p in providers.list_providers()):
        providers.create_provider(ProviderCreate(id=provider, base_url=url, protocol=protocol))
    providers.update_provider(provider, ProviderUpdate(base_url=url, protocol=protocol, api_key=key))
    models.create_model(ModelCreate(provider_id=provider, name=name, purpose='chat'))
