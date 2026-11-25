import base64
import json
import os
import subprocess
from pathlib import Path

import pytest

from phainon_agent.backend.workspace_permission import repair_workspace

pytestmark = pytest.mark.skipif(os.name != "nt", reason="Windows NTFS permissions")


def read_acl(path: Path) -> dict:
    script = """
    $ErrorActionPreference = 'Stop'
    $acl = [System.IO.Directory]::GetAccessControl($env:PHAINON_TEST_ACL_PATH)
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    $explicit = @($rules | Where-Object { -not $_.IsInherited -and $_.IdentityReference.Value -ne $sid } |
        ForEach-Object { @($_.IdentityReference.Value, $_.FileSystemRights, $_.AccessControlType,
            $_.InheritanceFlags, $_.PropagationFlags) -join ':' })
    $full = @($rules | Where-Object {
        $_.IdentityReference.Value -eq $sid -and $_.AccessControlType -eq 'Allow' -and
        $_.FileSystemRights -eq 'FullControl' -and
        $_.InheritanceFlags -eq 'ContainerInherit, ObjectInherit' -and -not $_.IsInherited
    })
    @{owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value;
      inheritanceProtected = $acl.AreAccessRulesProtected;
      explicit = $explicit; hasInheritableFullControl = ($full.Count -gt 0)} | ConvertTo-Json -Compress
    """
    encoded = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
        env={
            **os.environ,
            "PHAINON_TEST_ACL_PATH": str(path),
            "PSModulePath": str(
                Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/Modules"
            ),
        },
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


@pytest.mark.asyncio
async def test_permission_repair_preserves_owner_and_inheritance(tmp_path: Path) -> None:
    project = tmp_path / "isolated project"
    project.mkdir()
    subprocess.run(
        ["icacls.exe", str(project), "/grant", "*S-1-1-0:(OI)(CI)RX"],
        capture_output=True,
        check=True,
    )
    before = read_acl(project)
    await repair_workspace(project)
    after = read_acl(project)

    assert after == {**before, "hasInheritableFullControl": True}
    assert before["explicit"]


@pytest.mark.asyncio
async def test_permission_repair_rejects_volume_root(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="non-root"):
        await repair_workspace(Path(tmp_path.anchor))


@pytest.mark.asyncio
async def test_permission_repair_rejects_junction_in_project_path(tmp_path: Path) -> None:
    target = tmp_path / "target"
    (target / "nested").mkdir(parents=True)
    junction = tmp_path / "redirected"
    subprocess.run(
        ["cmd.exe", "/d", "/c", "mklink", "/J", str(junction), str(target)],
        capture_output=True,
        check=True,
    )
    with pytest.raises(ValueError, match="reparse point"):
        await repair_workspace(junction / "nested")
