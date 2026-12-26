from app.domain.users import CustomRole, User


def write_lead(client, headers, url, body):
    resource = url.removesuffix("/convert").removesuffix("/close")
    revision = client.get(resource, headers=headers).json()["revision"]
    send = client.patch if resource == url else client.post
    return send(url, headers=headers, json={"expected_revision": revision, **body})


def lead_employee(db, *permissions, scope="ALL"):
    from app.core.security import CurrentUser, stored_grants
    from app.core.tokens import build_access_token

    role = CustomRole(code="CUSTOM_LEAD_DESK", name="需求岗位", permissions=stored_grants(permissions))
    employee = User(username="lead_desk", display_name="跟进员工", password_hash="unused",
                    role=role.code, owner_scope=scope)
    db.add_all([role, employee])
    db.commit()
    identity = CurrentUser(id=employee.id, username=employee.username, roles=(role.code,))
    return employee, {"Authorization": "Bearer " + build_access_token(identity)}
