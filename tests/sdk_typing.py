"""Static contract examples. Run mypy with the installed Python SDK."""

from typing import assert_type

from open_dmrv.client import (
    Assessment,
    Client,
    Provider,
    Receipt,
    Reference,
    Target,
    VerificationResult,
)


async def review(
    client: Client, target: Target, claim: Reference
) -> VerificationResult:
    job = client.verify(
        target,
        claim=claim,
        verification_scope=["authenticity"],
        callback_uri="https://hooks.example.org/on_verify",
    )
    assert_type(await job.wait_for_acknowledgement(), Receipt)
    assert_type(job.result(), VerificationResult | None)
    return assert_type(await job.wait_for_result(), VerificationResult)


def answer(provider: Provider, decision: Assessment) -> str:
    request = provider.pending("verify")[0]
    assert_type(request["message"]["claim"], Reference)
    # Guard against accepting an unrelated request with the right result shape.
    provider.respond_to_verification(provider.pending("report")[0], decision)  # type: ignore[arg-type]
    return provider.respond_to_verification(request, decision)
